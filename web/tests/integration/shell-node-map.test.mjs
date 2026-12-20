// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mid-surface node a Shell body's nodes and elements map to (KOF-636):
// the app asks the Rust locator (crates/kofem-shellize/src/locator.rs) once
// for every node and element centroid it moves between the solid and the
// shell, and each must land on the truly nearest mid-surface node.

import { beforeAll, expect, test } from "bun:test";
import { mapToShellNodes } from "../../src/lib/solve/shellMapping.ts";
import { loadFem } from "../support/wasm.mjs";

beforeAll(async () => {
  await loadFem();
});

// A 4 × 4 grid of mid-surface nodes 10 apart in z = 0, two facets per square.
function plate() {
  const vertices = [];
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) vertices.push(10 * i, 10 * j, 0);
  const triangles = [];
  for (let j = 0; j < 3; j++)
    for (let i = 0; i < 3; i++) {
      const corner = 4 * j + i;
      triangles.push(
        corner,
        corner + 1,
        corner + 5,
        corner,
        corner + 5,
        corner + 4,
      );
    }
  return { vertices, triangles };
}

function bruteForceNearest(vertices, [x, y, z]) {
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < vertices.length / 3; i++) {
    const distance =
      (vertices[3 * i] - x) ** 2 +
      (vertices[3 * i + 1] - y) ** 2 +
      (vertices[3 * i + 2] - z) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

test("each node maps to the nearest mid-surface node", () => {
  const shell = plate();
  // Solid surface nodes half a wall above and below the plate, just either
  // side of the cell boundaries, and one well off the plate.
  const points = [
    [4.9, 0, 1],
    [5.1, 0, -1],
    [14.9, 25.1, 1],
    [29.9, 29.9, -1],
    [-40, 12, 3],
  ];
  const nodes = points.map(([x, y, z], i) => ({ id: 100 + i, x, y, z }));
  const map = mapToShellNodes(shell, nodes, [], new Map());
  points.forEach((point, i) =>
    expect(map.ofNode(100 + i)).toBe(bruteForceNearest(shell.vertices, point)),
  );
});

test("an element maps by its centroid", () => {
  const shell = plate();
  const nodes = [
    { id: 1, x: 20, y: 0, z: 1 },
    { id: 2, x: 30, y: 0, z: 1 },
    { id: 3, x: 30, y: 10, z: 1 },
    { id: 4, x: 30, y: 0, z: -1 },
  ];
  const element = {
    id: 7,
    type: "CTETRA",
    propertyId: 1,
    nodeIds: [1, 2, 3, 4],
  };
  const map = mapToShellNodes(
    shell,
    [],
    [element],
    new Map(nodes.map((node) => [node.id, node])),
  );
  // The centroid (27.5, 2.5, 0.5) lies nearest the node at (30, 0, 0).
  expect(map.ofElement(element)).toBe(3);
});

test("a node or element that was not mapped is an error", () => {
  const map = mapToShellNodes(plate(), [], [], new Map());
  expect(() => map.ofNode(5)).toThrow(/node 5/);
  expect(() =>
    map.ofElement({
      id: 9,
      type: "CTETRA",
      propertyId: 1,
      nodeIds: [1, 2, 3, 4],
    }),
  ).toThrow(/element 9/);
});

test("an element naming a missing node is an error", () => {
  expect(() =>
    mapToShellNodes(
      plate(),
      [],
      [{ id: 9, type: "CTETRA", propertyId: 1, nodeIds: [1, 2, 3, 4] }],
      new Map(),
    ),
  ).toThrow(/element 9 references unknown node id 1/);
});
