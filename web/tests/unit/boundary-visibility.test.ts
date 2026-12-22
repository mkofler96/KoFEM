// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The eye on a Boundary conditions row (KOF-539): it hides that support, load,
// tie, contact or coupling in the viewport and nowhere else. Hiding is display
// only, like hiding a body: the solve still receives every support and load,
// the analysis file does not record it, and another model opens with
// everything shown.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { DRAWN_BOUNDARY_KINDS } = await import("../../src/store/viewSlice");
const { solvePayload } = await import("../../src/lib/solve/payload");
const { serializeAnalysis, parseAnalysisFile } =
  await import("../../src/lib/analysisFile");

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

const state = () => useModelStore.getState();

describe("hiding a boundary condition row (KOF-539)", () => {
  beforeEach(() => {
    state().reset();
    state().setBodies(1);
    state().applyMeshResult(nodes, elements, sizes);
    state().createBcGroup(
      [{ label: "Face 1", nodeIds: [1, 2, 3], geometry: "face" }],
      [0, 1, 2],
      [0, 0, 0],
    );
    state().createLoadGroup(
      [{ label: "Face 2", nodeIds: [1, 2, 4], geometry: "face" }],
      0,
      0.1,
      "pressure",
    );
  });

  test("a model starts with every row shown", () => {
    for (const kind of DRAWN_BOUNDARY_KINDS)
      expect(state().hiddenBoundary[kind].includes(1)).toBe(false);
  });

  test("the eye hides only its own row, and a second click shows it", () => {
    state().toggleBoundaryVisibility("load", 1);
    expect(state().hiddenBoundary["load"].includes(1)).toBe(true);
    // Support 1 shares the id, not the row.
    expect(state().hiddenBoundary["bc"].includes(1)).toBe(false);
    state().toggleBoundaryVisibility("load", 1);
    expect(state().hiddenBoundary["load"].includes(1)).toBe(false);
  });

  test("the solve receives every support and load, hidden or not", () => {
    const shown = solvePayload(state());
    state().toggleBoundaryVisibility("bc", 1);
    state().toggleBoundaryVisibility("load", 1);
    expect(solvePayload(state())).toEqual(shown);
    expect(state().constraints.length).toBeGreaterThan(0);
    expect(state().surfaceLoads).toHaveLength(1);
  });

  test("hiding does not invalidate a result", () => {
    state().setResult({ displacements: new Float64Array(12) });
    state().toggleBoundaryVisibility("load", 1);
    expect(state().result).not.toBeNull();
  });

  test("the analysis file does not record what is hidden", () => {
    const shown = serializeAnalysis(state());
    state().toggleBoundaryVisibility("bc", 1);
    state().toggleBoundaryVisibility("load", 1);
    expect(serializeAnalysis(state())).toBe(shown);
  });

  test("another model opens with every row shown", () => {
    const file = parseAnalysisFile(serializeAnalysis(state()));
    state().toggleBoundaryVisibility("bc", 1);
    state().toggleBoundaryVisibility("load", 1);
    state().loadAnalysis(file);
    expect(state().hiddenBoundary["bc"].includes(1)).toBe(false);
    expect(state().hiddenBoundary["load"].includes(1)).toBe(false);
  });

  test("a new analysis starts with every row shown", () => {
    state().toggleBoundaryVisibility("tie", 3);
    state().reset();
    expect(state().hiddenBoundary["tie"].includes(3)).toBe(false);
  });
});
