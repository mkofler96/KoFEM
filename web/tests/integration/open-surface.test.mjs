// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A CAD file whose faces do not close into a solid (KOF-669). It used to
// import without a word and fail at every element size, for one with a missing
// face as "the surface mesh overlaps itself". tessellate_step must say so and
// where the faces are open, and close_gaps must close a small gap.
//
// The fixtures are a 40 × 30 × 20 mm plate with a Ø10 mm through hole, written
// as free IGES surfaces: in one the top face sits 0.02 mm too high, in the
// other it is missing.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  NETGEN_OPTIONS,
  TESSELLATION_OPTIONS,
} from "../../src/lib/engineOptions.ts";
import { loadEngine } from "../support/wasm.mjs";

const GAP = 0.02; // mm
const VOLUME = 40 * 30 * 20 - Math.PI * 5 ** 2 * 20; // mm³
const OPEN_EDGE_LENGTH = 2 * (40 + 30) + 2 * Math.PI * 5; // mm, of the top face

const OPTIONS = JSON.stringify({
  ...NETGEN_OPTIONS,
  max_element_size: 4,
  min_element_size: 0.4,
});

const fixture = (name) =>
  new Uint8Array(
    readFileSync(new URL(`../../../test_files/${name}`, import.meta.url)),
  );

function load(engine, bytes, format) {
  return engine.tessellate_step(
    bytes,
    JSON.stringify({ ...TESSELLATION_OPTIONS, format }),
  );
}

function errorOf(engine, call) {
  try {
    call();
  } catch (error) {
    return typeof error === "string" || error instanceof Error
      ? String(error)
      : engine.getExceptionMessage(error).join(": ");
  }
  return null;
}

function segmentLength(edges) {
  let total = 0;
  for (let i = 0; i < edges.length; i += 6)
    total += Math.hypot(
      edges[i + 3] - edges[i],
      edges[i + 4] - edges[i + 1],
      edges[i + 5] - edges[i + 2],
    );
  return total;
}

function meshVolume({ vertices, tetrahedra }) {
  const at = (node) => vertices.subarray(3 * node, 3 * node + 3);
  let total = 0;
  for (let t = 0; t < tetrahedra.length; t += 4) {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => at(tetrahedra[t + k]));
    const [u, v, w] = [b, c, d].map((p) => [0, 1, 2].map((k) => p[k] - a[k]));
    total +=
      Math.abs(
        u[0] * (v[1] * w[2] - v[2] * w[1]) -
          u[1] * (v[0] * w[2] - v[2] * w[0]) +
          u[2] * (v[0] * w[1] - v[1] * w[0]),
      ) / 6;
  }
  return total;
}

describe("faces 0.02 mm apart", () => {
  let engine = null;
  let opened = null;
  let tooWide = null;
  let closed = null;
  let mesh = null;

  beforeAll(async () => {
    engine = await loadEngine();
    opened = load(engine, fixture("plate_surfaces_gap.igs"), "iges");
    tooWide = errorOf(engine, () =>
      engine.close_gaps(JSON.stringify({ maxGap: GAP / 2 })),
    );
    const { bytes } = engine.close_gaps(JSON.stringify({ maxGap: 0.4 }));
    closed = load(engine, bytes, "step");
    mesh = engine.generate_fem_mesh(OPTIONS);
  });

  test("the import reports no body and both sides of the gap", () => {
    expect(opened.bodyCount).toBe(0);
    expect(segmentLength(opened.openSurface.edges)).toBeCloseTo(
      2 * OPEN_EDGE_LENGTH,
      0,
    );
  });

  test("it measures the gap", () => {
    expect(opened.openSurface.gap).toBeCloseTo(GAP, 4);
  });

  test("a gap wider than asked for is refused with its width", () => {
    expect(tooWide).toContain("0.02 mm");
  });

  test("closing it makes one closed solid of the same faces", () => {
    expect(closed.bodyCount).toBe(1);
    expect(closed.openSurface).toBeNull();
    expect(new Set(closed.triangleFaceIds).size).toBe(7);
  });

  test("the solid meshes to the plate's volume", () => {
    expect(meshVolume(mesh)).toBeGreaterThan(0.995 * VOLUME);
    expect(meshVolume(mesh)).toBeLessThan(1.005 * VOLUME);
  });
});

describe("a missing face", () => {
  let engine = null;
  let opened = null;
  let meshing = null;
  let closing = null;

  beforeAll(async () => {
    engine = await loadEngine();
    opened = load(engine, fixture("plate_surfaces_open.igs"), "iges");
    meshing = errorOf(engine, () => engine.generate_fem_mesh(OPTIONS));
    // Wider than the hole, so the limit is not what refuses it.
    closing = errorOf(engine, () =>
      engine.close_gaps(JSON.stringify({ maxGap: 100 })),
    );
  });

  test("the edges around the hole are open", () => {
    expect(opened.bodyCount).toBe(0);
    expect(segmentLength(opened.openSurface.edges)).toBeCloseTo(
      OPEN_EDGE_LENGTH,
      0,
    );
  });

  test("the gap is the distance across the hole", () => {
    expect(opened.openSurface.gap).toBeGreaterThan(5);
  });

  test("meshing says there is no closed solid, not that the mesh overlaps", () => {
    expect(meshing).toContain("no closed solid");
  });

  test("closing it is refused", () => {
    expect(closing).toContain("couldn't be closed");
  });
});

test("a closed set of surfaces has no open edges", async () => {
  const engine = await loadEngine();
  const opened = load(engine, fixture("cube_surfaces.igs"), "iges");
  expect(opened.bodyCount).toBe(1);
  expect(opened.openSurface).toBeNull();
});

test("a part that is already solid has no gap to close", async () => {
  const engine = await loadEngine();
  load(engine, fixture("cube_surfaces.igs"), "iges");
  expect(
    errorOf(engine, () => engine.close_gaps(JSON.stringify({ maxGap: 1 }))),
  ).toContain("already a closed solid");
});
