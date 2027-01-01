// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The out-of-plane field of a 2D result (KOF-522) as the viewport plots it:
// one value per triangle corner, node-averaged by the Rust module as the
// stress components are, each triangle weighed by its area times its body's
// thickness.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import { DEFAULT_AVERAGING, plottedField } from "../../src/lib/resultField.ts";

beforeAll(async () => {
  await loadFem();
});

// Two triangles of a unit square sharing nodes 0 and 2.
const nodes = [
  { id: 0, x: 0, y: 0, z: 0 },
  { id: 1, x: 1, y: 0, z: 0 },
  { id: 2, x: 1, y: 1, z: 0 },
  { id: 3, x: 0, y: 1, z: 0 },
];
const elements = [
  { id: 0, type: "CPLANE3", nodeIds: [0, 1, 2], propertyId: 1 },
  { id: 1, type: "CPLANE3", nodeIds: [0, 2, 3], propertyId: 1 },
];
const properties = [
  { id: 1, materialId: 1, discretization: "planeStress", planeThickness: "5" },
];

test("a mesh too small to fit takes the area-weighted mean at each node", () => {
  const result = {
    displacements: new Float64Array(12),
    plane: {
      idealisation: "plane_stress",
      order: 1,
      outOfPlane: Float64Array.from([2, 2, 2, 7, 7, 7]),
    },
  };
  const field = plottedField(
    result,
    "Out-of-plane strain εzz",
    nodes,
    elements,
    properties,
    "middle",
    DEFAULT_AVERAGING,
  );
  // Two triangles of constant value, too few samples for a fit (KOF-532):
  // equal areas, so the shared nodes 0 and 2 take the mean of the two in
  // either triangle.
  expect([...field.elementValues]).toEqual([4.5, 2, 4.5, 4.5, 4.5, 7]);
});

// A 2 × 2 grid of unit squares, each cut along its diagonal: 8 triangles, the
// centre node 4 shared by six of them. Corner values of x² + y vary within
// each triangle, so a fit through their samples and their mean differ.
const grid = (() => {
  const gridNodes = [];
  for (let j = 0; j <= 2; j++)
    for (let i = 0; i <= 2; i++)
      gridNodes.push({ id: 3 * j + i, x: i, y: j, z: 0 });
  const gridElements = [];
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const corner = 3 * j + i;
      for (const nodeIds of [
        [corner, corner + 1, corner + 4],
        [corner, corner + 4, corner + 3],
      ])
        gridElements.push({
          id: gridElements.length,
          type: "CPLANE3",
          nodeIds,
          propertyId: 1,
        });
    }
  const values = Float64Array.from(
    gridElements.flatMap((e) =>
      e.nodeIds.map((id) => gridNodes[id].x ** 2 + gridNodes[id].y),
    ),
  );
  return { nodes: gridNodes, elements: gridElements, values };
})();

const gridField = (order, method) =>
  plottedField(
    {
      displacements: new Float64Array(3 * grid.nodes.length),
      plane: { idealisation: "plane_stress", order, outOfPlane: grid.values },
    },
    "Out-of-plane strain εzz",
    grid.nodes,
    grid.elements,
    properties,
    "middle",
    { ...DEFAULT_AVERAGING, method },
  ).elementValues;

// The default averaging reads a 2D model's linear triangles by patch recovery
// and its quadratic ones by the mean, whose linear stress a linear fit only
// smooths (KOF-635).
test("the default averaging follows the order the triangles were solved at", () => {
  const patch = [...gridField(1, "patch")];
  const mean = [...gridField(1, "mean")];
  expect(patch).not.toEqual(mean);
  expect([...gridField(1, "element")]).toEqual(patch);
  expect([...gridField(2, "element")]).toEqual(mean);
  expect([...gridField(2, "patch")]).toEqual(patch);
});

// A plot keeps its field when the body changes between plane stress and plane
// strain (KOF-683): the other field's values are not this one's.
test.each([
  ["plane_strain", "Out-of-plane strain εzz"],
  ["plane_stress", "Out-of-plane stress σzz"],
])("a %s result has no values of %s", (idealisation, field) => {
  const result = {
    displacements: new Float64Array(12),
    plane: { idealisation, order: 1, outOfPlane: new Float64Array(6).fill(7) },
  };
  expect(
    plottedField(
      result,
      field,
      nodes,
      elements,
      properties,
      "middle",
      DEFAULT_AVERAGING,
    ),
  ).toBeNull();
});
