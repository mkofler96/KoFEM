// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plotted field, shared by the result surface's colours, the legend's
// range and the section cut (KOF-390), so the three cannot disagree. A
// displacement is given at the nodes: every element reads its nodes' values
// (KOF-428).

import { describe, expect, test } from "bun:test";
import {
  DEFAULT_AVERAGING,
  elementOffsets,
  extremeNode,
  fieldRange,
  nodeExtremes,
  plottedField,
  type PlottedField,
} from "../../src/lib/resultField";
import type { Element, Node } from "../../src/store/modelStore";

const nodes: Node[] = [
  { id: 10, x: 0, y: 0, z: 0 },
  { id: 11, x: 1, y: 0, z: 0 },
  { id: 12, x: 0, y: 1, z: 0 },
  { id: 13, x: 0, y: 0, z: 1 },
  // A coupling's reference point: no element uses it.
  { id: 14, x: 5, y: 5, z: 5 },
];
const elements: Element[] = [
  { id: 1, type: "CTETRA", nodeIds: [10, 11, 12, 13], propertyId: 1 },
];
const result = {
  displacements: Float64Array.from([
    0, 0, 0, 3, 4, 0, 0, -2, 0, 0, 0, 1, 0, 0, 9,
  ]),
  vonMises: Float64Array.from([42]),
};
const field = (type: "Ux" | "Uy" | "Displacement (magnitude)") =>
  plottedField(result, type, nodes, elements, [], "top", DEFAULT_AVERAGING)!;

describe("plottedField", () => {
  test("gives each displacement component and the magnitude per node", () => {
    expect([...field("Ux").nodeValues!]).toEqual([0, 3, 0, 0, 0]);
    expect([...field("Uy").nodeValues!]).toEqual([0, 4, -2, 0, 0]);
    expect([...field("Displacement (magnitude)").nodeValues!]).toEqual([
      0, 5, 2, 1, 9,
    ]);
  });

  test("reads a node field at every element node", () => {
    const uy = field("Uy");
    expect([...uy.offsets]).toEqual([0, 4]);
    expect([...uy.elementValues]).toEqual([0, 4, -2, 0]);
  });

  test("ranges a node field over every node, its reference points too", () => {
    expect(fieldRange(field("Displacement (magnitude)"))).toEqual({
      min: 0,
      max: 9,
    });
  });

  test("is null for von Mises when the result carries none", () => {
    expect(
      plottedField(
        { displacements: result.displacements },
        "Von Mises stress",
        nodes,
        elements,
        [],
        "top",
        DEFAULT_AVERAGING,
      ),
    ).toBeNull();
  });

  test("refuses a result that belongs to another mesh", () => {
    expect(() =>
      plottedField(
        { displacements: new Float64Array(6) },
        "Ux",
        nodes,
        elements,
        [],
        "top",
        DEFAULT_AVERAGING,
      ),
    ).toThrow("stale");
  });
});

describe("nodeExtremes", () => {
  // Two triangles sharing the edge 2–3, unaveraged: 1 in the first, 4 in the
  // second; node 5 is in neither.
  const flat: Node[] = [1, 2, 3, 4, 5].map((id) => ({ id, x: id, y: 0, z: 0 }));
  const facets: Element[] = [
    { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 },
    { id: 2, type: "CTRIA3", nodeIds: [2, 4, 3], propertyId: 1 },
  ];
  const jump: PlottedField = {
    elementValues: Float64Array.from([1, 1, 1, 4, 4, 4]),
    offsets: elementOffsets(facets),
    nodeValues: null,
    averagedNodes: new Uint32Array(),
  };

  test("takes the largest or smallest value the elements give a node", () => {
    expect([...nodeExtremes(jump, flat, facets, "max")].slice(0, 4)).toEqual([
      1, 4, 4, 4,
    ]);
    expect([...nodeExtremes(jump, flat, facets, "min")].slice(0, 4)).toEqual([
      1, 1, 1, 4,
    ]);
  });

  test("a node no element uses has no value", () => {
    expect(nodeExtremes(jump, flat, facets, "max")[4]).toBeNaN();
    expect(nodeExtremes(jump, flat, facets, "min")[4]).toBeNaN();
  });
});

describe("extremeNode", () => {
  test("is the first node of the largest or smallest value", () => {
    const values = Float64Array.from([2, 5, 1, 5, 1]);
    expect(extremeNode(values, "max")).toBe(1);
    expect(extremeNode(values, "min")).toBe(2);
  });

  test("skips the nodes without a value", () => {
    const values = Float64Array.from([NaN, 3, NaN, 7, NaN]);
    expect(extremeNode(values, "max")).toBe(3);
    expect(extremeNode(values, "min")).toBe(1);
  });

  test("refuses a field where no node has a value", () => {
    expect(() => extremeNode(Float64Array.from([NaN, NaN]), "max")).toThrow(
      "No node of the plotted field has a value",
    );
  });
});
