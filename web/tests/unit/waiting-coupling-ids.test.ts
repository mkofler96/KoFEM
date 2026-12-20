// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling waiting for a suppressed body keeps its reference point's node
// id, which is no node of the current mesh (KOF-628). No other reference
// point may be given that id, or the loads on the two points would be
// mistaken for one another when the body comes back. And a support or load
// that only waits (no selection applies now) belongs to no coupling: deleting
// a coupling must not take it.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { carryGroupsToMesh } = await import("../../src/lib/remeshGroups");
const { useModelStore } = await import("../../src/store/modelStore");

const face = (id: number, cadFaceId: number) => ({
  id,
  label: `Face ${id}`,
  nodeIds: [0],
  geometry: "face" as const,
  cadFaceId,
});
const coupling = (id: number, cadFaceId: number, refNodeId: number) => ({
  id,
  name: `Coupling${id}`,
  kind: "kinematic" as const,
  dofs: [0, 1, 2],
  faces: [face(10 + id, cadFaceId)],
  point: [0, 0, 0] as [number, number, number],
  refNodeId,
});

describe("reference points of waiting couplings (KOF-628)", () => {
  test("a re-mesh gives an active coupling a point no waiting coupling holds", () => {
    // Face 1 on body 1 (meshed, nodes 0..2), face 2 on suppressed body 2.
    // The waiting coupling holds point 3, the first id after the new mesh.
    const carried = carryGroupsToMesh(
      {
        bcGroups: [],
        loadGroups: [],
        tieGroups: [],
        contactGroups: [],
        couplingGroups: [coupling(1, 2, 3), coupling(2, 1, 9)],
      },
      [[0, 1, 2]],
      [1],
      new Set([0, 1, 2]),
      new Map(),
      new Map(),
      [],
      {
        bodies: new Set([2]),
        faceBodies: new Map([
          [1, [1]],
          [2, [2]],
        ]),
      },
    );
    expect(carried.waiting.couplings.map((w) => w.group.refNodeId)).toEqual([
      3,
    ]);
    expect(carried.couplingGroups.map((c) => c.refNodeId)).not.toContain(3);
  });

  describe("in the store", () => {
    beforeEach(() => {
      const state = useModelStore.getState();
      state.reset();
      useModelStore.setState({
        nodes: [
          { id: 0, x: 0, y: 0, z: 0 },
          { id: 1, x: 1, y: 0, z: 0 },
          { id: 2, x: 0, y: 1, z: 0 },
        ],
        waitingGroups: {
          bcEntries: [],
          loadEntries: [{ groupId: 1, at: 0, entry: face(1, 2) }],
          ties: [],
          contacts: [],
          couplings: [{ at: 0, group: coupling(1, 2, 3) }],
        },
        loadGroups: [
          {
            id: 1,
            name: "Fin load",
            dof: 1,
            totalForce: 1,
            kind: "force",
            components: [0, 1, 0],
            faces: [],
          },
        ],
      });
    });

    test("a new coupling's point is not a waiting coupling's", () => {
      useModelStore
        .getState()
        .createCouplingGroup(
          [{ label: "Face 1", nodeIds: [0, 1, 2], geometry: "face" }],
          [0, 0, 0],
          "kinematic",
          [0, 1, 2],
        );
      const [created] = useModelStore.getState().couplingGroups;
      expect(created.refNodeId).not.toBe(3);
    });

    test("deleting a coupling keeps a load that waits for a suppressed body", () => {
      const state = useModelStore.getState();
      state.createCouplingGroup(
        [{ label: "Face 1", nodeIds: [0, 1, 2], geometry: "face" }],
        [0, 0, 0],
        "kinematic",
        [0, 1, 2],
      );
      const [created] = useModelStore.getState().couplingGroups;
      useModelStore.getState().deleteCouplingGroup(created.id);
      expect(useModelStore.getState().loadGroups.map((g) => g.name)).toEqual([
        "Fin load",
      ]);
    });
  });
});
