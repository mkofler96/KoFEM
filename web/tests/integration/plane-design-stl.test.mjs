// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-666: a 2D topology design exports as the solid it stands for, its
// surface extruded through the thickness (plane strain: the depth), closed
// like a 3D design's export — never a zero-thickness open sheet. Through the
// Rust module as lib/planeDesignStl.ts calls it; the numerics are covered in
// crates/kofem-fem/tests/planar_extrusion.rs.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  buildDensitySurface,
  buildSmoothDensitySurface,
  nodalDensity,
} from "../../src/lib/densityField.ts";
import { planeSlab, planeDesignStl } from "../../src/lib/planeDesignStl.ts";
import { loadFem } from "../support/wasm.mjs";

beforeAll(async () => {
  await loadFem();
});

const HEIGHT = 5;
const THICKNESS = 5;

// A 2 × 2 grid of 10 mm squares at z = HEIGHT, each split into two CPLANE3,
// as a 2D model meshed on a plate's top face has it. Node ids start at 1.
const nodes = [];
for (let row = 0; row < 3; row++)
  for (let column = 0; column < 3; column++)
    nodes.push({
      id: 1 + 3 * row + column,
      x: 10 * column,
      y: 10 * row,
      z: HEIGHT,
    });
const elements = [];
for (let row = 0; row < 2; row++)
  for (let column = 0; column < 2; column++) {
    const corner = 1 + 3 * row + column;
    elements.push(
      {
        id: elements.length + 1,
        type: "CPLANE3",
        nodeIds: [corner, corner + 1, corner + 4],
        propertyId: 1,
      },
      {
        id: elements.length + 2,
        type: "CPLANE3",
        // Clockwise about +z: the export orients it.
        nodeIds: [corner, corner + 3, corner + 4],
        propertyId: 1,
      },
    );
  }
// The left column of squares kept, the right one not.
const density = new Float64Array([1, 1, 0, 0, 1, 1, 0, 0]);

const FACE_FRAME = {
  origin: [0, 0, HEIGHT],
  u: [1, 0, 0],
  v: [0, 1, 0],
  normal: [0, 0, 1],
};

function parseStl(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint32(80, true);
  expect(buffer.byteLength).toBe(84 + 50 * count);
  const triangles = [];
  for (let tri = 0; tri < count; tri++) {
    const base = 84 + tri * 50 + 12;
    const corner = (k) =>
      [0, 1, 2].map((c) => view.getFloat32(base + 12 * k + 4 * c, true));
    triangles.push([corner(0), corner(1), corner(2)]);
  }
  return triangles;
}

// Directed edges not used exactly once, or whose reverse is not: 0 for a
// closed, consistently wound surface.
function openEdges(triangles) {
  const uses = new Map();
  const key = (p) => p.join(",");
  for (const tri of triangles)
    for (let k = 0; k < 3; k++) {
      const edge = `${key(tri[k])}|${key(tri[(k + 1) % 3])}`;
      uses.set(edge, (uses.get(edge) ?? 0) + 1);
    }
  let open = 0;
  for (const [edge, count] of uses) {
    const [from, to] = edge.split("|");
    if (count !== 1 || uses.get(`${to}|${from}`) !== 1) open++;
  }
  return open;
}

// Positive and equal to the enclosed volume only for a closed, outward-wound
// surface (divergence theorem).
function signedVolume(triangles) {
  let volume = 0;
  for (const [a, b, c] of triangles)
    volume +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) -
        a[1] * (b[0] * c[2] - b[2] * c[0]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6;
  return volume;
}

const zRange = (triangles) => {
  const heights = triangles.flat().map((corner) => corner[2]);
  return [Math.min(...heights), Math.max(...heights)];
};

describe("planeSlab", () => {
  test("a design on a CAD face fills the thickness behind the face, inside the body", () => {
    expect(planeSlab(FACE_FRAME, "face", THICKNESS)).toEqual({
      normal: [0, 0, 1],
      from: -THICKNESS,
      to: 0,
    });
  });

  test("a design on a cut plane is centred on it", () => {
    expect(planeSlab(FACE_FRAME, "plane", 4)).toEqual({
      normal: [0, 0, 1],
      from: -2,
      to: 2,
    });
  });

  test("a thickness that is not positive is refused", () => {
    expect(() => planeSlab(FACE_FRAME, "face", 0)).toThrow(/thickness/);
  });
});

describe("planeDesignStl", () => {
  test("the element view's design exports closed, through the thickness", () => {
    const surface = buildDensitySurface(nodes, elements, density, 0.5);
    const triangles = parseStl(
      planeDesignStl(
        surface,
        planeSlab(FACE_FRAME, "face", THICKNESS),
        "KoFEM test",
      ),
    );
    expect(openEdges(triangles)).toBe(0);
    expect(zRange(triangles)).toEqual([0, HEIGHT]);
    // The kept 10 × 20 mm column, 5 mm thick.
    expect(signedVolume(triangles)).toBeCloseTo(10 * 20 * THICKNESS, 3);
  });

  test("the smooth view's design exports closed too", () => {
    const field = nodalDensity(nodes, elements, density);
    const surface = buildSmoothDensitySurface(nodes, elements, field, 0.5);
    const triangles = parseStl(
      planeDesignStl(
        surface,
        planeSlab(FACE_FRAME, "face", THICKNESS),
        "KoFEM test",
      ),
    );
    expect(openEdges(triangles)).toBe(0);
    expect(zRange(triangles)).toEqual([0, HEIGHT]);
    expect(signedVolume(triangles)).toBeGreaterThan(0);
  });

  test("a surface that is not in the plane is refused, naming the extrusion", () => {
    const surface = buildDensitySurface(nodes, elements, density, 0.5);
    const tilted = planeSlab(
      { ...FACE_FRAME, normal: [1, 0, 0] },
      "face",
      THICKNESS,
    );
    expect(() => planeDesignStl(surface, tilted, "KoFEM test")).toThrow(
      /planar extrusion/,
    );
  });
});
