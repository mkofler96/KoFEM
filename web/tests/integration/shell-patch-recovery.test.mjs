// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plotted stress is recovered at the nodes by a patch fit to the values
// at the element corners (kofem_fem::element_nodal_field, KOF-532, KOF-428),
// so a node where few elements meet does not inherit their corner scatter: a
// shell's facets and a 2D model's plane triangles alike.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import {
  DEFAULT_AVERAGING,
  elementNodeVonMises,
  nodeExtremes,
  plottedField,
} from "../../src/lib/resultField.ts";
import { safetyFactors } from "../../src/lib/safetyFactor.ts";

beforeAll(async () => {
  await loadFem();
});

// A flat 4 × 4 grid of unit squares, each split in two, the diagonals
// alternating.
const cells = 4;
const nodes = [];
for (let row = 0; row <= cells; row++)
  for (let column = 0; column <= cells; column++)
    nodes.push({ id: nodes.length + 1, x: column, y: row, z: 0 });
const id = (column, row) => row * (cells + 1) + column + 1;
const triangles = [];
for (let row = 0; row < cells; row++)
  for (let column = 0; column < cells; column++) {
    const corners = [
      id(column, row),
      id(column + 1, row),
      id(column + 1, row + 1),
      id(column, row + 1),
    ];
    const [lowLeft, lowRight, upRight, upLeft] = corners;
    if ((column + row) % 2 === 0)
      triangles.push([lowLeft, lowRight, upRight], [lowLeft, upRight, upLeft]);
    else
      triangles.push([lowLeft, lowRight, upLeft], [lowRight, upRight, upLeft]);
  }

// A linear σxx, and each facet's constant value: the field at its centroid,
// at each of its corners, which the corner average cannot recover at an edge.
const linear = (node) => 10 + 3 * node.x - 2 * node.y;
const cornerTensors = Float64Array.from(
  triangles.flatMap((facet) => {
    const centre = {
      x: facet.reduce((sum, id) => sum + nodes[id - 1].x, 0) / 3,
      y: facet.reduce((sum, id) => sum + nodes[id - 1].y, 0) / 3,
    };
    return facet.flatMap(() => [linear(centre), 0, 0, 0, 0, 0]);
  }),
);
const result = {
  displacements: new Float64Array(3 * nodes.length),
  stress: { top: cornerTensors, middle: cornerTensors, bottom: cornerTensors },
};
const facets = (type) =>
  triangles.map((nodeIds, index) => ({
    id: index + 1,
    type,
    nodeIds,
    propertyId: 1,
  }));
// The default plot at each node.
const atNodes = (from, field, elements, properties) =>
  Array.from(
    nodeExtremes(
      plottedField(
        from,
        field,
        nodes,
        elements,
        properties,
        "top",
        DEFAULT_AVERAGING,
      ),
      nodes,
      elements,
      "max",
    ),
  );
const plotted = (type, properties) =>
  atNodes(result, "Normal stress σxx", facets(type), properties);

describe("plotted stress of triangles at their nodes", () => {
  test("a shell recovers a linear field at every node, its corner included", () => {
    const values = plotted("CTRIA3", [
      { id: 1, name: "P1", materialId: 1, thickness: 2 },
    ]);
    nodes.forEach((node, index) =>
      expect(values[index]).toBeCloseTo(linear(node), 9),
    );
  });

  test("a 2D model's plane triangles recover it too", () => {
    const values = plotted("CPLANE3", [
      { id: 1, name: "P1", materialId: 1, planeThickness: 2 },
    ]);
    nodes.forEach((node, index) =>
      expect(values[index]).toBeCloseTo(linear(node), 9),
    );
  });

  test("a shell's safety factor reads the plotted (recovered) von Mises", () => {
    const elements = facets("CTRIA3");
    const properties = [{ id: 1, name: "P1", materialId: 1, thickness: 2 }];
    // Uniaxial σxx > 0: von Mises is σxx at each facet corner.
    const plottedMax = Math.max(
      ...atNodes(result, "Von Mises stress", elements, properties),
    );
    const [row] = safetyFactors(
      elementNodeVonMises(result, elements),
      nodes,
      elements,
      properties,
      [
        {
          id: 1,
          name: "Steel",
          young: 210000,
          poisson: 0.3,
          yieldStrength: 355,
        },
      ],
      DEFAULT_AVERAGING,
    );
    expect(plottedMax).toBeCloseTo(linear({ x: 4, y: 0 }), 9);
    expect(row.maxVonMises).toBeCloseTo(plottedMax, 9);
  });
});
