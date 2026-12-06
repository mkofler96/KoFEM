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
