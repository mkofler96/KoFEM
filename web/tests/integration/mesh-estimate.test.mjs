// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The element count the Mesh panel shows, and the question it asks before a
// mesh a browser is unlikely to finish (KOF-618): the tessellation, bodies and
// sizes packed for the Rust module's estimateMeshElements. The numerics are
// covered in crates/kofem-fem/tests/mesh_estimate.rs; this checks which body
// is meshed at which size and how.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join as joinPath } from "path";
import { TESSELLATION_OPTIONS } from "../../src/lib/engineOptions.ts";
import { loadEngine, loadFem } from "../support/wasm.mjs";
import {
  estimateMesh,
  LARGE_MESH_ELEMENTS,
  packTessellation,
} from "../../src/lib/meshEstimate.ts";

beforeAll(async () => {
  await loadFem();
});

// A box on the x axis as the engine tessellates one: outward triangles, two
// per face, face ids counted on from `firstFace`.
function box(x, [sx, sy, sz], body, firstFace) {
  const points = [0, sz].flatMap((z) =>
    [
      [x, 0],
      [x + sx, 0],
      [x + sx, sy],
      [x, sy],
    ].map(([px, py]) => [px, py, z]),
  );
  const triangles = [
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

function join(a, b) {
  const n = a.points.length;
  return {
    points: [...a.points, ...b.points],
    triangles: [
      ...a.triangles,
      ...b.triangles.map(([i, j, k]) => [i + n, j + n, k + n]),
    ],
    bodyIds: [...a.bodyIds, ...b.bodyIds],
    faceIds: [...a.faceIds, ...b.faceIds],
  };
}

const body = (id, extra = {}) => ({ id, materialId: 1, ...extra });
const sizes = (max, extra = {}) => ({
  max,
  min: 0,
  regions: {},
  faces: {},
  ...extra,
});

// 6·V/h³ + 2·A/h²: the estimate the suggested size was calibrated with.
const count = (volume, area, h) => (6 * volume) / h ** 3 + (2 * area) / h ** 2;

const beam = packTessellation(box(0, [1000, 100, 100], 1, 1));
const BEAM = { volume: 1e7, area: 420_000 };
const pair = packTessellation(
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

  test("leaves out a suppressed body, a beam and a derived property", () => {
    const one = count(CUBE.volume, CUBE.area, 10);
    for (const left of [
      { suppressed: true },
      { discretization: "beam" },
      { sourceBodyId: 1 },
    ])
      expect(
        estimateMesh(pair, [body(1), body(2, left)], sizes(10)),
      ).toBeCloseTo(one, 3);
  });

  // Netgen grades the volume from a finer face too (KOF-630): the
  // tetrahedra under the face come on top of its triangles.
  test("counts a face with a size of its own and the volume under it", () => {
    // Face 1 of a cube, 100 × 100 mm, at 2 mm: 5000 triangles.
    const cube = packTessellation(box(0, [100, 100, 100], 1, 1));
    const own = estimateMesh(cube, [body(1)], sizes(20, { faces: { 1: 2 } }));
    const rest = count(CUBE.volume, CUBE.area - 1e4, 20);
    expect(own).toBeGreaterThan(rest + (2 * 1e4) / 2 ** 2);
  });

  // A section through a closed body is at most half its surface: from both
  // sides the surface covers it once.
  test("of a 2D body on a cut plane is at most half its surface", () => {
    const plate = packTessellation(box(0, [200, 100, 10], 1, 1));
    const planeStress = body(1, {
      discretization: "planeStress",
      planeBasis: {
        basis: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] },
        frame: {
          origin: [0, 0, 5],
          u: [1, 0, 0],
          v: [0, 1, 0],
          normal: [0, 0, 1],
        },
        depth: 10,
      },
    });
    expect(estimateMesh(plate, [planeStress], sizes(0.5))).toBeCloseTo(
      (2 * 46_000) / 2 / 0.5 ** 2,
      3,
    );
  });

  // The engine meshes a 2D body on a face at the finer of the body's and the
  // face's size (domain_sizes in engine/cpp/plane_basis.cpp).
  test("of a 2D body on a face is that face, at its own size if finer", () => {
    const plate = packTessellation(box(0, [200, 100, 10], 1, 1));
    // Face 2 is the 200 × 100 mm top.
    const onTop = body(1, {
      discretization: "planeStrain",
      planeBasis: {
        basis: { kind: "face", face: 2 },
        frame: {
          origin: [0, 0, 10],
          u: [1, 0, 0],
          v: [0, 1, 0],
          normal: [0, 0, 1],
        },
        depth: 10,
      },
    });
    expect(estimateMesh(plate, [onTop], sizes(5))).toBeCloseTo(
      (2 * 20_000) / 5 ** 2,
      3,
    );
    expect(
      estimateMesh(plate, [onTop], sizes(5, { faces: { 2: 1 } })),
    ).toBeCloseTo(2 * 20_000, 3);
  });

  test("is refused for a body the tessellation does not have", () => {
    expect(() => estimateMesh(beam, [body(1), body(3)], sizes(10))).toThrow(
      /body 3/,
    );
  });
});

describe("the packed tessellation", () => {
  // The estimate client keeps its answers per packed tessellation: a Mesh
  // panel opened again packs the same object (KOF-630).
  test("is packed once per geometry", () => {
    const surface = box(0, [100, 100, 100], 1, 1);
    expect(packTessellation(surface)).toBe(packTessellation(surface));
    expect(packTessellation({ ...surface })).not.toBe(
      packTessellation(surface),
    );
  });
});

describe("a tessellation saved without body ids", () => {
  test("has no estimate: which triangle is whose body is not known", () => {
    const { bodyIds: _, ...old } = box(0, [100, 100, 100], 1, 1);
    expect(packTessellation(old)).toBeNull();
  });
});

describe("the question before a mesh", () => {
  const large = (size) =>
    estimateMesh(beam, [body(1)], sizes(size)) > LARGE_MESH_ELEMENTS;

  test("comes for a typo, not for a size that meshes", () => {
    expect(large(0.5)).toBe(true);
    expect(large(5)).toBe(false);
  });
});

// Tetrahedra C++ Netgen made of real parts at the app's options
// (NETGEN_OPTIONS, min size = target size / 10), in engine engine-2e3c4281d03e on
// 13 Dec 2026 (KOF-630), each part at the size suggested for 50 000 elements
// and at twice that. Meshing takes minutes, so the counts are recorded; the
// estimate is checked against them. The bracket of new_bracket_2.stp was
// estimated at 50 000 and Netgen made 518 041: its short edges and small
// fillets refine the mesh far below the target size.
const NETGEN_TETRAHEDRA = [
  { file: "new_bracket_2.stp", size: 2.71, tetrahedra: 518_041 },
  { file: "new_bracket_2.stp", size: 8, tetrahedra: 177_548 },
  { file: "Wall Bracket.stp", size: 3.22, tetrahedra: 50_744 },
  { file: "Wall Bracket.stp", size: 6.44, tetrahedra: 37_095 },
  { file: "crane_holder_only.step", size: 2.95, tetrahedra: 63_364 },
  { file: "crane_holder_only.step", size: 5.9, tetrahedra: 16_284 },
  { file: "tube.stp", size: 1.78, tetrahedra: 30_780 },
  { file: "tube.stp", size: 3.56, tetrahedra: 3_574 },
  { file: "two_boxes.stp", size: 0.817, tetrahedra: 35_916 },
  { file: "two_boxes.stp", size: 1.634, tetrahedra: 4_873 },
  { file: "I_beam.step", size: 4.9, tetrahedra: 41_352 },
  { file: "I_beam.step", size: 9.8, tetrahedra: 4_808 },
  { file: "full-crane-hook.step", size: 3.84, tetrahedra: 56_310 },
  { file: "full-crane-hook.step", size: 7.68, tetrahedra: 23_779 },
  { file: "fin_two_parts.step", size: 2.82, tetrahedra: 35_380 },
  { file: "fin_two_parts.step", size: 5.64, tetrahedra: 6_068 },
];

// How far the estimate may be from Netgen's count, either way. The furthest
// is the tube at 3.56 mm, 2.05 times too high: the 6·V/h³ + 2·A/h² the
// estimate starts from overcounts a thin tube's wall.
const ESTIMATE_FACTOR = 2.1;

const tessellations = new Map();
async function tessellationOf(file) {
  if (tessellations.has(file)) return tessellations.get(file);
  const engine = await loadEngine();
  const step = readFileSync(
    joinPath(import.meta.dir, "../../../test_files", file),
  );
  const tessellated = engine.tessellate_step(
    new Uint8Array(step),
    JSON.stringify(TESSELLATION_OPTIONS),
  );
  const xyz = tessellated.vertices;
  const corners = tessellated.triangles;
  const points = [];
  for (let i = 0; i < xyz.length; i += 3)
    points.push([xyz[i], xyz[i + 1], xyz[i + 2]]);
  const triangles = [];
  for (let i = 0; i < corners.length; i += 3)
    triangles.push([corners[i], corners[i + 1], corners[i + 2]]);
  const surface = {
    packed: packTessellation({
      points,
      triangles,
      bodyIds: Array.from(tessellated.triangleBodyIds),
      faceIds: Array.from(tessellated.triangleFaceIds),
    }),
    bodies: tessellated.bodyCount,
  };
  tessellations.set(file, surface);
  return surface;
}

describe("on real parts", () => {
  for (const { file, size, tetrahedra } of NETGEN_TETRAHEDRA)
    test(`${file} at ${size} mm is within ${ESTIMATE_FACTOR}× of Netgen's ${tetrahedra}`, async () => {
      const { packed, bodies } = await tessellationOf(file);
      const properties = Array.from({ length: bodies }, (_, i) => body(i + 1));
      const estimate = estimateMesh(
        packed,
        properties,
        sizes(size, { min: size / 10 }),
      );
      expect(estimate).toBeGreaterThan(tetrahedra / ESTIMATE_FACTOR);
      expect(estimate).toBeLessThan(tetrahedra * ESTIMATE_FACTOR);
    });
});
