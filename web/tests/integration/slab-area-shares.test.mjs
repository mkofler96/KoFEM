// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The browser binding of kofem_fem::slab_area_shares (the physics is checked
// in crates/kofem-fem/tests/slab_area_shares.rs): the area shares of a hole's
// wall between two depths, one per point, as a screw's engaged length grips
// it. Here, that the binding takes flat arrays, returns a share per point and
// passes the refusals on.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const SIDES = 16;
const RADIUS = 6;
const RINGS = [0, 2.5, 5, 7.5, 10];

// A faceted hole along −y from y = 0, as the crane's screw holes run.
function hole() {
  const points = [];
  for (const depth of RINGS)
    for (let side = 0; side < SIDES; side++) {
      const angle = (2 * Math.PI * side) / SIDES;
      points.push(RADIUS * Math.cos(angle), -depth, RADIUS * Math.sin(angle));
    }
  const node = (ring, side) => ring * SIDES + (side % SIDES);
  const triangles = [];
  for (let ring = 0; ring < RINGS.length - 1; ring++)
    for (let side = 0; side < SIDES; side++)
      triangles.push(
        node(ring, side),
        node(ring, side + 1),
        node(ring + 1, side + 1),
        node(ring, side),
        node(ring + 1, side + 1),
        node(ring + 1, side),
      );
  return {
    points: Float64Array.from(points),
    triangles: Uint32Array.from(triangles),
  };
}

test("the shares of a hole's top 4 mm sum to its area and centre on its axis", () => {
  const { points, triangles } = hole();
  const shares = fem.slabAreaShares(
    points,
    triangles,
    Float64Array.from([0, 0, 0]),
    Float64Array.from([0, -1, 0]),
    0,
    4,
  );
  expect(shares.length).toBe(points.length / 3);
  let total = 0;
  const centroid = [0, 0, 0];
  shares.forEach((share, node) => {
    total += share;
    for (let c = 0; c < 3; c++) centroid[c] += share * points[3 * node + c];
  });
  const perimeter = 2 * SIDES * RADIUS * Math.sin(Math.PI / SIDES);
  expect(total / (4 * perimeter)).toBeCloseTo(1, 12);
  expect(centroid[0] / total).toBeCloseTo(0, 12);
  expect(centroid[1] / total).toBeCloseTo(-2, 12);
  expect(centroid[2] / total).toBeCloseTo(0, 12);
  // Below the ring at 5 mm, no share.
  shares.forEach((share, node) => {
    if (points[3 * node + 1] < -5) expect(share).toBe(0);
  });
});

test("a slab that misses the hole is refused", () => {
  const { points, triangles } = hole();
  expect(() =>
    fem.slabAreaShares(
      points,
      triangles,
      Float64Array.from([0, 0, 0]),
      Float64Array.from([0, -1, 0]),
      20,
      30,
    ),
  ).toThrow(/no area/);
});
