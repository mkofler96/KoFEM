// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A split keeps what is picked on the faces it does not change (KOF-628). The
// engine says which face of the split geometry each old face became, when the
// cut left it as it was (faceSources); a selection on such a face is kept on
// its new number and re-resolved by the next mesh, and only what is on a face
// the cut changed is cleared and named.

import { describe, expect, test } from "bun:test";
import { groupsAfterEdit } from "../../src/lib/editGroups.ts";
import { remeshNotice } from "../../src/lib/remeshGroups.ts";

const face = (id, cadFaceId, extra = {}) => ({
  id,
  label: `Face ${id}`,
  nodeIds: [1, 2, 3],
  geometry: "face",
  cadFaceId,
  ...extra,
});

// Old faces 1..4. The cut split face 3 into new faces 5 and 6; faces 1, 2 and
// 4 stay, renumbered 1, 3, 4.
const faceSources = [1, 0, 2, 4, 0, 0];

const groups = {
  bcGroups: [
    {
      id: 1,
      name: "Clamp",
      dofs: [0, 1, 2],
      values: [0, 0, 0],
      faces: [face(1, 2)],
    },
  ],
  loadGroups: [
    {
      id: 1,
      name: "Push",
      dof: 1,
      totalForce: 10,
      kind: "force",
      faces: [face(2, 1), face(3, 3)],
    },
    {
      id: 2,
      name: "Cut",
      dof: 1,
      totalForce: 10,
      kind: "force",
      faces: [face(4, 3)],
    },
    {
      id: 3,
      name: "On the coupling",
      dof: 1,
      totalForce: 1,
      kind: "force",
      faces: [{ id: 5, label: "Point", nodeIds: [900], geometry: "point" }],
    },
  ],
  tieGroups: [
    {
      id: 1,
      name: "Tie1",
      facesA: [face(6, 1)],
      facesB: [face(7, 3)],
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
      faces: [face(8, 4)],
      point: [0, 0, 0],
      refNodeId: 900,
    },
  ],
};

const edited = groupsAfterEdit(groups, faceSources);
const named = edited.dropped.join(" | ");

describe("a split keeps the groups on faces it does not change (KOF-628)", () => {
  test("a support on an unchanged face is kept on the face's new number", () => {
    expect(edited.bcGroups).toHaveLength(1);
    expect(edited.bcGroups[0].faces[0].cadFaceId).toBe(3);
  });

  test("its nodes are left for the next mesh to resolve", () => {
    expect(edited.bcGroups[0].faces[0].nodeIds).toEqual([]);
  });

  test("a load keeps its unchanged faces and loses the cut one", () => {
    const push = edited.loadGroups.find((g) => g.name === "Push");
    expect(push.faces.map((f) => f.cadFaceId)).toEqual([1]);
    expect(named).toContain("Push Face 3");
  });

  test("a load only on the cut face is cleared and named", () => {
    expect(edited.loadGroups.some((g) => g.name === "Cut")).toBe(false);
    expect(named).toContain("Cut — nothing left to apply it to");
  });

  test("a coupling on an unchanged face is kept, with what is on its point", () => {
    expect(edited.couplingGroups.map((c) => c.faces[0].cadFaceId)).toEqual([4]);
    const point = edited.loadGroups.find((g) => g.name === "On the coupling");
    expect(point.faces[0].nodeIds).toEqual([900]);
  });

  test("a tie that lost a side is cleared and named", () => {
    expect(edited.tieGroups).toEqual([]);
    expect(named).toContain("Tie1 — a side has nothing left to tie");
  });

  test("the notice says what was kept and what to pick again", () => {
    expect(remeshNotice(edited)).toMatch(/^Kept 3 .*Cleared — pick again:/);
  });
});

describe("a split that changes nothing a group is on", () => {
  test("clears nothing", () => {
    const untouched = groupsAfterEdit(
      { ...groups, loadGroups: [], tieGroups: [] },
      faceSources,
    );
    expect(untouched.dropped).toEqual([]);
  });
});
