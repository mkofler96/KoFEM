// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The cut-plane preview of a 2D body's basis prompt (KOF-522): the plane's
// frame as the engine sets it up, the slider's range, and the outline of the
// body's section through the Rust section cut, at any normal.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import {
  frameAbout,
  offsetRange,
  planeRectangle,
  sectionOutline,
} from "../../src/lib/planeSection.ts";

beforeAll(async () => {
  await loadFem();
});

// A unit cube's surface: 12 triangles over its 8 corners.
const corners = Array.from({ length: 8 }, (_, i) => [
  i & 1,
  (i >> 1) & 1,
  (i >> 2) & 1,
]);
const quads = [
  [0, 1, 3, 2],
  [4, 6, 7, 5],
  [0, 4, 5, 1],
  [2, 3, 7, 6],
  [0, 2, 6, 4],
  [1, 5, 7, 3],
];
const triangles = quads.flatMap(([a, b, c, d]) => [
  [a, b, c],
  [a, c, d],
]);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("frameAbout", () => {
  test("is orthonormal and right-handed for any normal", () => {
    for (const normal of [
      [0, 0, 1],
      [1, 0, 0],
      [1, 2, 3],
    ]) {
      const { u, v, normal: n } = frameAbout(normal);
      expect(dot(u, u)).toBeCloseTo(1, 12);
      expect(dot(v, v)).toBeCloseTo(1, 12);
      expect(dot(u, v)).toBeCloseTo(0, 12);
      expect(dot(u, n)).toBeCloseTo(0, 12);
      expect(dot(n, normal)).toBeGreaterThan(0);
    }
  });

  test("u is x for a plane normal to z, as the engine's frame", () => {
    const { u, v } = frameAbout([0, 0, 1]);
    expect(u).toEqual([1, 0, 0]);
    expect(v).toEqual([0, 1, 0]);
  });
});

test("the slider runs across the part along the normal", () => {
  expect(offsetRange(corners, [0, 0, 2])).toEqual({ min: 0, max: 1 });
  const diagonal = offsetRange(corners, [1, 1, 1]);
  expect(diagonal.min).toBeCloseTo(0, 12);
  expect(diagonal.max).toBeCloseTo(Math.sqrt(3), 12);
});

test("the plane is drawn in the plane, across the part", () => {
  const rectangle = planeRectangle(corners, [0, 0, 1], 0.5);
  expect(rectangle).toHaveLength(18);
  for (let i = 2; i < 18; i += 3) expect(rectangle[i]).toBeCloseTo(0.5, 6);
});

describe("sectionOutline", () => {
  test("an axis plane outlines the cube's square section", () => {
    const lines = sectionOutline(corners, triangles, [0, 0, 1], 0.25);
    let length = 0;
    for (let i = 0; i < lines.length; i += 6) {
      expect(lines[i + 2]).toBeCloseTo(0.25, 6);
      length += Math.hypot(
        lines[i + 3] - lines[i],
        lines[i + 4] - lines[i + 1],
        lines[i + 5] - lines[i + 2],
      );
    }
    expect(length).toBeCloseTo(4, 6);
  });

  test("a skew plane outlines its hexagon through the centre", () => {
    const normal = [1, 1, 1];
    const lines = sectionOutline(corners, triangles, normal, Math.sqrt(3) / 2);
    let length = 0;
    for (let i = 0; i < lines.length; i += 6) {
      const point = [lines[i], lines[i + 1], lines[i + 2]];
      expect(dot(point, normal) / Math.sqrt(3)).toBeCloseTo(
        Math.sqrt(3) / 2,
        5,
      );
      length += Math.hypot(
        lines[i + 3] - lines[i],
        lines[i + 4] - lines[i + 1],
        lines[i + 5] - lines[i + 2],
      );
    }
    // A regular hexagon of side √2 / 2.
    expect(length).toBeCloseTo(6 * (Math.SQRT2 / 2), 5);
  });
});
