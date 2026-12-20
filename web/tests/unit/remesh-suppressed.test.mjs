// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Supports, loads and connections on a suppressed body wait for it (KOF-628).
// A suppressed body is left out of the mesh, so its CAD faces are not on the
// new mesh's surface; what was picked on them is kept aside, not cleared, and
// comes back where it was when the body is meshed again.

import { describe, expect, test } from "bun:test";
import { carryGroupsToMesh, remeshNotice } from "../../src/lib/remeshGroups.ts";
import { NOTHING_WAITS, restoreWaiting } from "../../src/lib/waitingGroups.ts";

// CAD face 1 is on body 1 (nodes 10..12), faces 2 and 3 on body 2 (nodes
// 20..22 and 30..32).
const fullMesh = {
  surfaceTriangles: [
    [10, 11, 12],
    [20, 21, 22],
    [30, 31, 32],
  ],
  surfaceFaceIds: [1, 2, 3],
  nodeIds: new Set([10, 11, 12, 20, 21, 22, 30, 31, 32]),
};
// Body 2 suppressed: only face 1 is meshed.
const withoutBody2 = {
  surfaceTriangles: [[10, 11, 12]],
  surfaceFaceIds: [1],
  nodeIds: new Set([10, 11, 12]),
};
const faceBodies = new Map([
  [1, [1]],
  [2, [2]],
  [3, [2]],
]);

const face = (id, cadFaceId, nodeIds = [0]) => ({
  id,
  label: `Face ${cadFaceId}`,
  nodeIds,
  geometry: "face",
  cadFaceId,
});

const groups = {
  bcGroups: [
    {
      id: 1,
      name: "Clamp",
      dofs: [0, 1, 2],
      values: [0, 0, 0],
      faces: [face(1, 1)],
    },
  ],
  loadGroups: [
    // Picked on body 1, then body 2, then body 1 again: the order comes back.
    {
      id: 1,
      name: "Push",
      dof: 1,
      totalForce: 10,
      kind: "force",
      components: [0, 10, 0],
      faces: [face(2, 1), face(3, 2), face(4, 3)],
    },
    // Only on body 2.
    {
      id: 2,
      name: "Fin load",
      dof: 1,
      totalForce: 5,
      kind: "force",
      components: [0, 5, 0],
      faces: [face(5, 3)],
    },
    // On the reference point of the coupling on body 2.
    {
      id: 3,
      name: "Point load",
      dof: 1,
      totalForce: 1,
      kind: "force",
      components: [0, 1, 0],
      faces: [{ id: 6, label: "Point", nodeIds: [500], geometry: "point" }],
    },
  ],
  tieGroups: [
    {
      id: 1,
      name: "Tie1",
      facesA: [face(7, 1)],
      facesB: [face(8, 2)],
      extent: "full",
      searchDistance: 0,
      method: "mpc",
    },
  ],
  contactGroups: [],
  couplingGroups: [
    {
      id: 1,
      name: "Coupling1",
      faces: [face(9, 3)],
      point: [0, 0, 0],
      refNodeId: 500,
    },
  ],
};

function carry(model, mesh, suppressedBodies) {
  return carryGroupsToMesh(
    model,
    mesh.surfaceTriangles,
    mesh.surfaceFaceIds,
    mesh.nodeIds,
    new Map(),
    new Map(),
    [],
    { bodies: new Set(suppressedBodies), faceBodies },
  );
}

const suppressed = carry(groups, withoutBody2, [2]);

describe("meshing with a body suppressed (KOF-628)", () => {
  test("nothing on the suppressed body is cleared", () => {
    expect(suppressed.dropped).toEqual([]);
  });

  // What is on a suppressed body is suppressed with it and comes back with
  // it; the tree shows that, so the mesh panel has nothing to add (KOF-633).
  test("suppressing a body leaves no notice", () => {
    expect(remeshNotice(suppressed)).toBeNull();
  });

  test("the notice counts as kept only what still applies", () => {
    // A support on a face the new mesh lost is cleared, so the notice says
    // what was kept: Clamp and Push. Fin load and Point load wait.
    const lostFace = carry(
      {
        ...groups,
        bcGroups: [
          ...groups.bcGroups,
          { id: 2, name: "Lost", dofs: [0], values: [0], faces: [face(10, 4)] },
        ],
      },
      withoutBody2,
      [2],
    );
    expect(lostFace.dropped).not.toEqual([]);
    const notice = remeshNotice(lostFace);
    expect(notice).toMatch(/^Kept 2 support\/load\/tie groups/);
    expect(notice).toContain("Lost");
    for (const name of ["Fin load", "Point load", "Tie1", "Coupling1"])
      expect(notice).not.toContain(name);
  });

  test("a load partly on the suppressed body applies to the rest only", () => {
    const push = suppressed.loadGroups.find((g) => g.name === "Push");
    expect(push.faces.map((f) => f.cadFaceId)).toEqual([1]);
  });

  test("a load only on the suppressed body stays, with nothing to apply to", () => {
    const fin = suppressed.loadGroups.find((g) => g.name === "Fin load");
    expect(fin.faces).toEqual([]);
  });

  test("a connection to the suppressed body waits whole", () => {
    expect(suppressed.tieGroups).toEqual([]);
    expect(suppressed.couplingGroups).toEqual([]);
    expect(suppressed.referenceNodes).toEqual([]);
    expect(suppressed.waiting.ties.map((t) => t.group.name)).toEqual(["Tie1"]);
    expect(suppressed.waiting.couplings.map((c) => c.group.name)).toEqual([
      "Coupling1",
    ]);
  });

  test("a load on a waiting coupling's reference point waits with it", () => {
    const point = suppressed.loadGroups.find((g) => g.name === "Point load");
    expect(point.faces).toEqual([]);
    expect(
      suppressed.waiting.loadEntries.map((w) => [w.groupId, w.entry.id]),
    ).toEqual([
      [1, 3],
      [1, 4],
      [2, 5],
      [3, 6],
    ]);
  });

  test("the support on the other body is carried as always", () => {
    expect(suppressed.bcGroups[0].faces[0].nodeIds).toEqual([10, 11, 12]);
  });
});

describe("meshing again with the body back (KOF-628)", () => {
  const back = carry(
    restoreWaiting(
      {
        bcGroups: suppressed.bcGroups,
        loadGroups: suppressed.loadGroups,
        tieGroups: suppressed.tieGroups,
        contactGroups: suppressed.contactGroups,
        couplingGroups: suppressed.couplingGroups,
      },
      suppressed.waiting,
    ),
    fullMesh,
    [],
  );
  const never = carry(groups, fullMesh, []);

  test("everything comes back, in the order it was picked", () => {
    expect(back.waiting).toEqual(NOTHING_WAITS);
    expect(back.dropped).toEqual([]);
    expect(back.loadGroups).toEqual(never.loadGroups);
    expect(back.bcGroups).toEqual(never.bcGroups);
    expect(back.tieGroups).toEqual(never.tieGroups);
    expect(back.couplingGroups).toEqual(never.couplingGroups);
  });
});

describe("what is not on a suppressed body is cleared as before", () => {
  test("a face missing from the mesh on a body that is meshed is named", () => {
    const missing = carry(
      {
        ...groups,
        tieGroups: [],
        couplingGroups: [],
        loadGroups: [groups.loadGroups[1]],
      },
      withoutBody2,
      [],
    );
    expect(missing.waiting).toEqual(NOTHING_WAITS);
    expect(missing.dropped.join(" | ")).toContain(
      "CAD face 3 is not on the new mesh's surface",
    );
  });
});
