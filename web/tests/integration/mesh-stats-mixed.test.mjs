// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mesh statistics an example page states for beams joined to tetrahedra
// (KOF-553): a quadratic tetrahedron adds a node on every edge, with three
// DOFs, and a beam node carries six.

import { expect, test } from "bun:test";
import { buildMeshStats } from "../../../examples/validation/lib/app-model.mjs";

// One tetrahedron (nodes 1–4) and a beam from its node 4 to node 5.
function build(order) {
  return {
    meshSettings: { order, maxElementSize: 5, minElementSize: 0.1 },
    nodes: [1, 2, 3, 4, 5].map((id) => ({ id, x: id, y: 0, z: 0 })),
    elements: [
      { id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 },
      { id: 2, type: "CBEAM", nodeIds: [4, 5], propertyId: 2 },
    ],
  };
}

test("beams on linear tetrahedra: three DOFs a node, six on a beam node", () => {
  const stats = buildMeshStats(build(1));
  expect(stats).toMatchObject({ order: 1, nodes: 5, dofs: 3 * 5 + 3 * 2 });
});

test("beams on quadratic tetrahedra count the six edge nodes too", () => {
  const stats = buildMeshStats(build(2));
  expect(stats).toMatchObject({
    order: 2,
    vertices: 5,
    nodes: 5 + 6,
    dofs: 3 * (5 + 6) + 3 * 2,
  });
});
