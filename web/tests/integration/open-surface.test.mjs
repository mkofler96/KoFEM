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
//
// Beside a closed body the open one used to vanish (IGES) or be drawn and
// meshed as a skin of body 1 (STEP). The fixtures for that are a closed box of
// 30 × 30 × 20 mm and, 30 mm beside it, one of 20 × 30 × 20 mm whose top face
// is too high or missing; the STEP files list the open one first, and one of
// them has a second closed box.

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
    expect(opened.openSurface.leftOut).toHaveLength(0);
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

  test("it is no gap", () => {
    expect(opened.openSurface.gap).toBeNull();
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

test("a face closed by itself is a body", async () => {
  const engine = await loadEngine();
  const opened = load(engine, fixture("sphere_surface.igs"), "iges");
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

const OPEN_BOX_AREA = 2 * (20 + 30) * 20 + 20 * 30; // mm², without its top face
const OPEN_BOX_EDGES = 2 * (20 + 30); // mm, around the missing top face

function triangleArea(corners) {
  let total = 0;
  for (let i = 0; i < corners.length; i += 9) {
    const [u, v] = [3, 6].map((k) =>
      [0, 1, 2].map((c) => corners[i + k + c] - corners[i + c]),
    );
    total +=
      Math.hypot(
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ) / 2;
  }
  return total;
}

const usedNodes = ({ tetrahedra }) => new Set(tetrahedra).size;

describe.each([
  ["closed_box_and_open_box.igs", "iges", 1, 6],
  ["open_box_and_solid.step", "step", 1, 6],
  ["open_box_and_two_solids.step", "step", 2, 11],
])("an open body beside closed ones: %s", (file, format, bodies, faces) => {
  let engine = null;
  let opened = null;
  let mesh = null;

  beforeAll(async () => {
    engine = await loadEngine();
    opened = load(engine, fixture(file), format);
    mesh = engine.generate_fem_mesh(OPTIONS);
  });

  test("the missing face is no gap", () => {
    expect(opened.openSurface.gap).toBeNull();
  });

  test("only the closed ones are bodies", () => {
    expect(opened.bodyCount).toBe(bodies);
    expect(new Set(opened.triangleFaceIds).size).toBe(faces);
  });

  test("the open one is reported with its faces and open edges", () => {
    expect(triangleArea(opened.openSurface.leftOut)).toBeCloseTo(
      OPEN_BOX_AREA,
      1,
    );
    expect(segmentLength(opened.openSurface.edges)).toBeCloseTo(
      OPEN_BOX_EDGES,
      3,
    );
  });

  test("the closed ones mesh without it", () => {
    expect(meshVolume(mesh)).toBeCloseTo(
      30 * 30 * 20 + (bodies - 1) * 20 * 30 * 20,
      0,
    );
    expect(usedNodes(mesh)).toBe(mesh.vertices.length / 3);
  });
});

test("closing the gap of an open body adds it after the closed one", async () => {
  const engine = await loadEngine();
  const opened = load(engine, fixture("closed_box_and_gap_box.igs"), "iges");
  expect(opened.bodyCount).toBe(1);
  expect(opened.openSurface.gap).toBeCloseTo(GAP, 4);

  const edit = engine.close_gaps(JSON.stringify({ maxGap: 0.4 }));
  const closed = load(engine, edit.bytes, "step");
  expect(Array.from(edit.bodySources)).toEqual([1, 0]);
  expect(closed.bodyCount).toBe(2);
  expect(closed.openSurface).toBeNull();
  // The closed box ends at x = 30 mm, where the open one is yet to start.
  const firstCorner = closed.vertices[3 * closed.triangles[0]];
  expect(closed.triangleBodyIds[0]).toBe(1);
  expect(firstCorner).toBeLessThanOrEqual(30);
});

test("a geometry edit keeps the open body in the file", async () => {
  const engine = await loadEngine();
  load(engine, fixture("open_box_and_two_solids.step"), "step");
  const { bytes } = engine.boolean_geometry(
    JSON.stringify({ op: "union", target: 1, tools: [2] }),
  );
  const joined = load(engine, bytes, "step");
  expect(joined.bodyCount).toBe(1);
  expect(triangleArea(joined.openSurface.leftOut)).toBeCloseTo(
    OPEN_BOX_AREA,
    1,
  );
});

// Every edge of a missing face is near the next one, which must not make the
// hole a gap: closing it would pull the faces around it together (KOF-669).
test.each([
  ["a round hole of 1 mm edges", "open_round_hole.igs"],
  ["a strip 0.3 mm wide", "open_narrow_strip.igs"],
])("%s is no gap and stays open", async (_, name) => {
  const engine = await loadEngine();
  expect(load(engine, fixture(name), "iges").openSurface.gap).toBeNull();
  expect(
    errorOf(engine, () => engine.close_gaps(JSON.stringify({ maxGap: 100 }))),
  ).toContain("couldn't be closed");
});

// The two faces meet at both ends of the seam and are 0.3 mm apart between.
test("a slit in one seam is a gap and closes", async () => {
  const engine = await loadEngine();
  const opened = load(engine, fixture("open_slit.igs"), "iges");
  expect(opened.openSurface.gap).toBeCloseTo(0.3, 3);
  const { bytes } = engine.close_gaps(JSON.stringify({ maxGap: 0.4 }));
  expect(load(engine, bytes, "step").bodyCount).toBe(1);
});
