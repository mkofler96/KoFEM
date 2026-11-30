// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A shell's plotted stress is recovered at its nodes by a patch fit to the
// facet-centroid values (kofem_fem::nodal_recovery_corners, KOF-532), so a
// node where few facets meet does not inherit their corner scatter. A 2D
// model's plane triangles keep the volume-weighted average.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import { nodalResultValues } from "../../src/lib/resultField.ts";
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

// A linear σxx, and each facet's corner values scattered about it by an error
// that sums to zero over the facet, as a facet's corner extrapolation does.
const linear = (node) => 10 + 3 * node.x - 2 * node.y;
const cornerTensors = Float64Array.from(
  triangles.flatMap((facet, index) => {
    const scatter = index % 2 === 0 ? 4 : 3;
    return facet.flatMap((nodeId, k) => [
      linear(nodes[nodeId - 1]) +
        [scatter, -0.25 * scatter, -0.75 * scatter][k],
      0,
      0,
      0,
      0,
      0,
    ]);
  }),
);
const result = {
  displacements: new Float64Array(3 * nodes.length),
  stress: { top: cornerTensors, middle: cornerTensors, bottom: cornerTensors },
};
const plotted = (type, properties) =>
  Array.from(
    nodalResultValues(
      result,
      "Normal stress σxx",
      nodes,
      triangles.map((nodeIds, index) => ({
        id: index + 1,
        type,
        nodeIds,
        propertyId: 1,
      })),
      properties,
      "top",
    ),
  );

describe("plotted stress of triangles at their nodes", () => {
  test("a shell recovers a linear field at every node, its corner included", () => {
    const values = plotted("CTRIA3", [
      { id: 1, name: "P1", materialId: 1, thickness: 2 },
    ]);
    nodes.forEach((node, index) =>
      expect(values[index]).toBeCloseTo(linear(node), 9),
    );
  });

  test("a 2D model's plane triangles keep the average at the corner node", () => {
    const values = plotted("CPLANE3", [
      { id: 1, name: "P1", materialId: 1, planeThickness: 2 },
    ]);
    // Node 1 lies on facets 1 and 2 only, at their first corners: errors +4
    // and +3 over equal areas.
    expect(values[0]).toBeCloseTo(linear(nodes[0]) + 3.5, 9);
  });

  test("a shell's safety factor reads the plotted (recovered) von Mises", () => {
    const elements = triangles.map((nodeIds, index) => ({
      id: index + 1,
      type: "CTRIA3",
      nodeIds,
      propertyId: 1,
    }));
    const properties = [{ id: 1, name: "P1", materialId: 1, thickness: 2 }];
    // One von Mises value per facet, linear over the grid at the centroids.
    const vonMises = Float64Array.from(triangles, (facet) =>
      linear({
        x: facet.reduce((sum, id) => sum + nodes[id - 1].x, 0) / 3,
        y: facet.reduce((sum, id) => sum + nodes[id - 1].y, 0) / 3,
      }),
    );
    const plottedMax = Math.max(
      ...nodalResultValues(
        { ...result, vonMises },
        "Von Mises stress",
        nodes,
        elements,
        properties,
        "top",
      ),
    );
    const [row] = safetyFactors(vonMises, nodes, elements, properties, [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, yieldStrength: 355 },
    ]);
    expect(row.maxVonMises).toBeCloseTo(plottedMax, 9);
  });
});
