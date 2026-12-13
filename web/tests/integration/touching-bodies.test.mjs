// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bodies that touch only along an edge are not joined (KOF-623), on the real
// pipeline: test_files/two_boxes_edge.stp is two_boxes.stp with the second
// 20×10×10 box moved 10 mm along y, so the boxes touch only along the edge
// x = 20, y = 10. The engine's imprint shares that edge, and Netgen gives
// both boxes the same nodes on it; separateBodies (lib/interfaceSplit) gives
// each box its own, at the same places. Two boxes that share a face
// (two_boxes.stp) stay as the engine meshed them: interface-split.test.mjs.

import { readFileSync } from "node:fs";
import { beforeAll, expect, test } from "bun:test";
import { separateBodies } from "../../src/lib/interfaceSplit.ts";
import { storedMesh } from "../../src/lib/storedMesh.ts";
import { loadEngine, loadFem } from "../support/wasm.mjs";

const properties = [
  { id: 1, materialId: 1 },
  { id: 2, materialId: 1 },
];

let joined = null;
let separated = null;

function bodyNodes(mesh, body) {
  return new Set(
    mesh.elements
      .filter((element) => element.propertyId === body)
      .flatMap((element) => element.nodeIds),
  );
}

function sharedNodes(mesh) {
  const first = bodyNodes(mesh, 1);
  return [...bodyNodes(mesh, 2)].filter((id) => first.has(id));
}

beforeAll(async () => {
  await loadFem();
  const engine = await loadEngine();
  engine.tessellate_step(
    new Uint8Array(
      readFileSync(
        new URL("../../../test_files/two_boxes_edge.stp", import.meta.url),
      ),
    ),
    JSON.stringify({ deflection_relative: 0.001, angular_deflection: 0.5 }),
  );
  const dto = engine.generate_fem_mesh(
    JSON.stringify({
      max_element_size: 5.0,
      min_element_size: 0.5,
      grading: 0.3,
      second_order: false,
      elementsperedge: 2.0,
      elementspercurve: 2.0,
      optsteps_2d: 3,
      optsteps_3d: 3,
    }),
  );
  engine.free_geometry_cache();
  joined = storedMesh(
    dto,
    { properties, suppressedBodyIds: [], shellBodyIds: new Set() },
    () => undefined,
  );
  separated = separateBodies(joined, null, properties);
});

test("the engine joins the boxes on the edge they touch along", () => {
  const byId = new Map(joined.nodes.map((node) => [node.id, node]));
  const shared = sharedNodes(joined);
  expect(shared.length).toBeGreaterThan(1);
  for (const id of shared) {
    const node = byId.get(id);
    expect(Math.abs(node.x - 20)).toBeLessThan(1e-9);
    expect(Math.abs(node.y - 10)).toBeLessThan(1e-9);
  }
});

test("each box gets its own nodes on the edge, at the same places", () => {
  const shared = sharedNodes(joined);
  expect(sharedNodes(separated)).toEqual([]);
  expect(separated.nodes.length).toBe(joined.nodes.length + shared.length);
  expect(separated.elements.length).toBe(joined.elements.length);
  const byId = new Map(separated.nodes.map((node) => [node.id, node]));
  const onEdge = (body) =>
    [...bodyNodes(separated, body)]
      .map((id) => byId.get(id))
      .filter(
        (node) => Math.abs(node.x - 20) < 1e-9 && Math.abs(node.y - 10) < 1e-9,
      )
      .map((node) => `${node.x},${node.y},${node.z}`)
      .sort();
  expect(onEdge(1)).toHaveLength(shared.length);
  expect(onEdge(2)).toEqual(onEdge(1));
});

test("the surface triangles stay one per face, each on its own box's nodes", () => {
  expect(separated.surfaceTriangles.length).toBe(
    joined.surfaceTriangles.length,
  );
  expect(separated.surfaceFaceIds).toEqual(joined.surfaceFaceIds);
  const first = bodyNodes(separated, 1);
  const second = bodyNodes(separated, 2);
  for (const triangle of separated.surfaceTriangles)
    expect(
      triangle.every((id) => first.has(id)) ||
        triangle.every((id) => second.has(id)),
    ).toBe(true);
});
