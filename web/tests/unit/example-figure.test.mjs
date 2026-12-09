// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The static figure of an optimized design on an example page
// (examples/validation/lib/render.mjs designFigure, KOF-315): the smooth
// surface the app draws, in its one colour, shaded by its vertex normals and
// with no element edges.

import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import {
  designFigure,
  renderPng,
} from "../../../examples/validation/lib/render.mjs";

/** RGBA pixels of a PNG written by renderPng (8-bit RGBA, one IDAT). */
function pixels(png) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  let offset = 8;
  const idat = [];
  while (offset < png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") idat.push(png.subarray(offset + 8, offset + 8 + len));
    offset += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = 4 * width;
  const out = Buffer.alloc(height * stride);
  // PNG's Paeth predictor (PNG specification, section 9.4).
  const paeth = (left, up, upLeft) => {
    const estimate = left + up - upLeft;
    const dLeft = Math.abs(estimate - left),
      dUp = Math.abs(estimate - up),
      dUpLeft = Math.abs(estimate - upLeft);
    return dLeft <= dUp && dLeft <= dUpLeft
      ? left
      : dUp <= dUpLeft
        ? up
        : upLeft;
  };
  for (let y = 0; y < height; y++) {
    const type = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const filtered = raw[y * (stride + 1) + 1 + i];
      const left = i >= 4 ? out[y * stride + i - 4] : 0;
      const up = y ? out[(y - 1) * stride + i] : 0;
      const upLeft = y && i >= 4 ? out[(y - 1) * stride + i - 4] : 0;
      const predicted = [
        0,
        left,
        up,
        (left + up) >> 1,
        paeth(left, up, upLeft),
      ][type];
      out[y * stride + i] = (filtered + predicted) & 0xff;
    }
  }
  return { width, height, rgba: out };
}

// A square of two triangles facing the camera, its normals tilted towards one
// side so smooth shading varies across it.
const square = (normals) => ({
  positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
  normals,
  triangles: [0, 1, 2, 0, 2, 3],
  colour: [0.4, 0.4, 0.4],
});
const facing = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1];
const tilted = [-0.6, 0, 0.8, 0.6, 0, 0.8, 0.6, 0, 0.8, -0.6, 0, 0.8];
const VIEW = [0, 0, -1];

describe("designFigure", () => {
  test("draws every pixel in the surface's one neutral colour, with no edges", () => {
    const { png, meta } = designFigure(square(facing), {
      view: VIEW,
      width: 120,
    });
    expect(meta).toEqual({ kind: "design", deform: 0, width: 120, height: 90 });
    const { rgba } = pixels(png);
    const shades = new Set();
    for (let k = 0; k < rgba.length; k += 4) {
      if (rgba[k + 3] !== 255) continue; // the square's border, partly covered
      expect(rgba[k]).toBe(rgba[k + 1]);
      expect(rgba[k + 1]).toBe(rgba[k + 2]);
      shades.add(rgba[k]);
    }
    // One flat face, one normal, no darker edge lines along the diagonal.
    expect(shades.size).toBe(1);
  });

  test("shades by the vertex normals, so a curved surface reads as smooth", () => {
    const { png } = designFigure(square(tilted), { view: VIEW, width: 120 });
    const { width, height, rgba } = pixels(png);
    const row = Math.floor(height / 2);
    const grey = (x) => rgba[4 * (row * width + x)];
    // Both points lie in the upper-left triangle, whose face normal faces the
    // camera: only interpolated vertex normals make the shade change there.
    expect(grey(Math.round(width * 0.25))).toBeLessThan(
      grey(Math.round(width * 0.45)),
    );
  });
});

describe("renderPng", () => {
  test("refuses a scalar-coloured figure without a range", () => {
    const { positions, triangles } = square(facing);
    expect(() =>
      renderPng(
        {
          positions,
          displacements: positions.map(() => 0),
          scalars: [0, 1, 2, 3],
          triangles,
        },
        { width: 120, view: VIEW, deformScale: 0 },
      ),
    ).toThrow(/needs a range/);
  });
});
