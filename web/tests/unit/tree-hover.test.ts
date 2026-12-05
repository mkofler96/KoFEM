// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-574: hovering a support, load, tie, contact or coupling row in the model
// tree lights up what it stands for in the view. hoveredBoundary picks the
// entries to draw from the groups the view shows: a hidden group (not shown)
// lights up nothing, a tie or contact both its surfaces, a coupling its
// surface and its reference point.

import { describe, expect, test } from "bun:test";
import { hoveredBoundary } from "../../src/store/treeHover";

const face = (id: number, nodeIds: number[]) => ({
  id,
  label: `Face ${id}`,
  nodeIds,
  geometry: "face" as const,
});

const shown = {
  bc: [{ id: 1, faces: [face(1, [1, 2, 3])] }],
  load: [{ id: 2, faces: [face(2, [4, 5, 6])] }],
  tie: [{ id: 3, facesA: [face(3, [7, 8, 9])], facesB: [face(4, [10, 11])] }],
  contact: [{ id: 4, facesA: [face(5, [12])], facesB: [face(6, [13])] }],
  coupling: [{ id: 5, faces: [face(7, [14, 15, 16])], refNodeId: 99 }],
};

describe("hoveredBoundary", () => {
  test("nothing hovered lights up nothing", () => {
    expect(hoveredBoundary(shown, null)).toBeNull();
  });

  // The key, nodes and geometry of each lit entry, for comparison.
  const lit = (item: Parameters<typeof hoveredBoundary>[1]) =>
    hoveredBoundary(shown, item)?.entries.map((e) => [
      e.key,
      e.nodeIds,
      e.geometry,
    ]);

  test("a support lights up its faces", () => {
    expect(lit({ kind: "bc", id: 1 })).toEqual([["1", [1, 2, 3], "face"]]);
    expect(hoveredBoundary(shown, { kind: "bc", id: 1 })?.refNodeId).toBe(null);
  });

  test("a load lights up its faces", () => {
    expect(lit({ kind: "load", id: 2 })).toEqual([["2", [4, 5, 6], "face"]]);
  });

  test("a tie lights up both its surfaces, each entry with its own key", () => {
    expect(lit({ kind: "tie", id: 3 })).toEqual([
      ["a3", [7, 8, 9], "face"],
      ["b4", [10, 11], "face"],
    ]);
  });

  test("a contact lights up both its surfaces", () => {
    expect(
      hoveredBoundary(shown, { kind: "contact", id: 4 })?.entries,
    ).toHaveLength(2);
  });

  test("a coupling lights up its surface and its reference point", () => {
    expect(lit({ kind: "coupling", id: 5 })).toEqual([
      ["7", [14, 15, 16], "face"],
    ]);
    expect(hoveredBoundary(shown, { kind: "coupling", id: 5 })?.refNodeId).toBe(
      99,
    );
  });

  test("a group the view does not show lights up nothing", () => {
    expect(hoveredBoundary({ ...shown, bc: [] }, { kind: "bc", id: 1 })).toBe(
      null,
    );
  });

  test("a face refinement is drawn on the geometry, not here", () => {
    expect(
      hoveredBoundary(shown, { kind: "faceRefinement", id: 1 }),
    ).toBeNull();
  });
});
