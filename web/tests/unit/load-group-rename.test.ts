// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A renamed load is quoted by its new name: each surface load the solve
// receives carries its group's name into refusals (KOF-462). A name is not
// physics, so the rename keeps the result.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { addSelection } = await import("../../src/store/viewSlice");

const nodes = [
  { id: 1, x: 0, y: 0, z: 0 },
  { id: 2, x: 1, y: 0, z: 0 },
  { id: 3, x: 0, y: 1, z: 0 },
  { id: 4, x: 0, y: 0, z: 1 },
];
const elements = [
  { id: 1, type: "CTETRA" as const, nodeIds: [1, 2, 3, 4], propertyId: 1 },
];
const sizes = { max: 1, min: 0.1, regions: {}, faces: {} };

describe("renaming a load group (KOF-462)", () => {
  beforeEach(() => {
    const state = useModelStore.getState();
    state.reset();
    // A model starts as the New empty analysis tile starts it.
    state.selectTreeNode(addSelection("geometry"));
    state.setBodies(1);
    state.applyMeshResult(nodes, elements, sizes);
    state.createLoadGroup(
      [{ label: "Face 1", nodeIds: [1, 2, 3], geometry: "face" }],
      0,
      0.1,
      "pressure",
    );
  });

  test("the surface load the solve receives takes the new name", () => {
    const { loadGroups } = useModelStore.getState();
    useModelStore.getState().renameLoadGroup(loadGroups[0].id, "Top plate");
    expect(useModelStore.getState().surfaceLoads.map((l) => l.name)).toEqual([
      "Top plate",
    ]);
  });

  test("the result stands", () => {
    const result = { displacements: new Float64Array(12) };
    useModelStore.getState().setResult(result);
    const { loadGroups } = useModelStore.getState();
    useModelStore.getState().renameLoadGroup(loadGroups[0].id, "Top plate");
    expect(useModelStore.getState().result).toBe(result);
  });
});
