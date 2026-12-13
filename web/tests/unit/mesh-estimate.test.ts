// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The element count the Mesh panel shows, and the question it asks before a
// mesh a browser is unlikely to finish (KOF-618).

import { describe, expect, test } from "bun:test";
import {
  estimateMesh,
  formatEstimate,
  LARGE_MESH_ELEMENTS,
  measureBodies,
} from "../../src/lib/meshEstimate.ts";
import type { MeshSizes, Property } from "../../src/store/geometrySlice.ts";

type Point = [number, number, number];

// A box on the x axis as the engine tessellates one: outward triangles, two
// per face, face ids counted on from `firstFace`.
function box(x: number, [sx, sy, sz]: Point, body: number, firstFace: number) {
  const points: Point[] = [0, sz].flatMap((z) =>
    [
      [x, 0],
      [x + sx, 0],
      [x + sx, sy],
      [x, sy],
    ].map(([px, py]): Point => [px, py, z]),
  );
  const triangles: Point[] = [
    [0, 2, 1],
    [0, 3, 2],
    [4, 5, 6],
    [4, 6, 7],
    [0, 1, 5],
    [0, 5, 4],
    [3, 7, 6],
    [3, 6, 2],
    [0, 4, 7],
    [0, 7, 3],
    [1, 2, 6],
    [1, 6, 5],
  ];
  return {
    points,
    triangles,
    bodyIds: triangles.map(() => body),
    faceIds: triangles.map((_, t) => firstFace + Math.floor(t / 2)),
  };
}

function join(a: ReturnType<typeof box>, b: ReturnType<typeof box>) {
  const n = a.points.length;
  return {
    points: [...a.points, ...b.points],
    triangles: [
      ...a.triangles,
      ...b.triangles.map(([i, j, k]): Point => [i + n, j + n, k + n]),
    ],
    bodyIds: [...a.bodyIds, ...b.bodyIds],
    faceIds: [...a.faceIds, ...b.faceIds],
  };
}

const body = (id: number, extra: Partial<Property> = {}): Property => ({
  id,
  materialId: 1,
  ...extra,
});
const sizes = (max: number, extra: Partial<MeshSizes> = {}): MeshSizes => ({
  max,
  min: 0,
  regions: {},
  faces: {},
  ...extra,
});

// 6·V/h³ + 2·A/h²: the estimate the suggested size was calibrated with.
const count = (volume: number, area: number, h: number) =>
  (6 * volume) / h ** 3 + (2 * area) / h ** 2;

const beam = measureBodies(box(0, [1000, 100, 100], 1, 1));
const BEAM = { volume: 1e7, area: 420_000 };
const pair = measureBodies(
  join(box(0, [100, 100, 100], 1, 1), box(200, [100, 100, 100], 2, 7)),
);
const CUBE = { volume: 1e6, area: 60_000 };

describe("the estimate", () => {
  test("of one body at one size", () => {
    expect(estimateMesh(beam, [body(1)], sizes(10))).toBeCloseTo(
      count(BEAM.volume, BEAM.area, 10),
      3,
    );
  });

  test("meshes each body at its own size", () => {
    expect(
      estimateMesh(pair, [body(1), body(2)], sizes(20, { regions: { 2: 1 } })),
    ).toBeCloseTo(
      count(CUBE.volume, CUBE.area, 20) + count(CUBE.volume, CUBE.area, 1),
      0,
    );
  });

  test("leaves out a suppressed body and a beam, which get no volume mesh", () => {
    const one = count(CUBE.volume, CUBE.area, 10);
    for (const left of [
      { suppressed: true },
      { discretization: "beam" as const },
    ])
      expect(
        estimateMesh(pair, [body(1), body(2, left)], sizes(10)),
      ).toBeCloseTo(one, 3);
  });

  test("counts the triangles of a face with a size of its own", () => {
    // Face 1, the 1000 × 100 mm bottom, at 0.5 mm: 800 000 triangles.
    const own = estimateMesh(beam, [body(1)], sizes(20, { faces: { 1: 0.5 } }));
    const rest = count(BEAM.volume, BEAM.area - 1e5, 20);
    expect(own).toBeCloseTo(rest + (2 * 1e5) / 0.5 ** 2, 0);
  });

  // A section through a closed body is at most half its surface: from both
  // sides the surface covers it once.
  test("of a 2D body is the triangles of its section, not a volume", () => {
    const plate = measureBodies(box(0, [200, 100, 10], 1, 1));
    expect(
      estimateMesh(
        plate,
        [body(1, { discretization: "planeStress" })],
        sizes(0.5),
      ),
    ).toBeCloseTo((2 * 46_000) / 2 / 0.5 ** 2, 3);
  });
});

describe("the question before a mesh", () => {
  const large = (size: number) =>
    estimateMesh(beam, [body(1)], sizes(size)) > LARGE_MESH_ELEMENTS;

  test("comes for a typo, not for a size that meshes", () => {
    expect(large(0.5)).toBe(true);
    expect(large(5)).toBe(false);
  });
});

describe("the count as text", () => {
  test.each([
    [523, "520"],
    [12_345, "12K"],
    [1_234_567, "1.2M"],
    [478_000_000, "480M"],
    [32_000_000_000, "32B"],
  ])("%d reads %s", (n, text) => {
    expect(formatEstimate(n, "en-US")).toBe(text);
  });

  test("in the user's language", () => {
    expect(formatEstimate(478_000_000, "de-DE")).toBe("480\u00a0Mio.");
  });
});
