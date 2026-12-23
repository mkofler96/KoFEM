// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The analysis report's numbers through the Rust module, as the report calls
// it (KOF-391): reportStats(displacements, nodal von Mises, mesh) → [max |u|, its
// node, max von Mises, 99th percentile]. The numerics are covered in
// crates/kofem-fem/tests/report_stats.rs.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

// `count` nodes zigzagging along x, joined into a strip of shell facets
// (i, i + 1, i + 2) of thickness 1: every node is used.
function strip(count) {
  const points = Float64Array.from({ length: 3 * count }, (_, k) =>
    k % 3 === 0 ? Math.floor(k / 3) : k % 3 === 1 ? Math.floor(k / 3) % 2 : 0,
  );
  const facets = Uint32Array.from(
    { length: 3 * (count - 2) },
    (_, k) => Math.floor(k / 3) + (k % 3),
  );
  return { points, facets, thicknesses: new Float64Array(count - 2).fill(1) };
}

const stats = (displacements, vonMises, mesh) =>
  fem.reportStats(
    displacements,
    vonMises,
    mesh.points,
    new Uint32Array(),
    4,
    new Uint32Array(),
    mesh.facets,
    mesh.thicknesses,
  );

test("reportStats reads the peaks and the 99th percentile", () => {
  const displacements = new Float64Array(3 * 101);
  displacements.set([1, 0, 0, 3, -4, 0, 0, 0, 2]);
  const vonMises = Float64Array.from({ length: 101 }, (_, i) => i);
  const [maxU, node, maxVm, p99] = stats(displacements, vonMises, strip(101));
  expect(maxU).toBe(5);
  expect(node).toBe(1);
  expect(maxVm).toBe(100);
  expect(p99).toBeCloseTo(99, 12);
});

test("reportStats refuses a field that is not three values per node", () => {
  expect(() =>
    stats(Float64Array.from([1, 2]), Float64Array.from([1, 1, 1]), strip(3)),
  ).toThrow(/not three per node/);
});

test("reportStats refuses a missing stress at a node an element uses", () => {
  expect(() =>
    stats(new Float64Array(9), Float64Array.from([1, NaN, 1]), strip(3)),
  ).toThrow(/no value at node 1/);
});
