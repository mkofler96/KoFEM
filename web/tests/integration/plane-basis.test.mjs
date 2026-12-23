// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D basis of a body (KOF-521, part of KOF-408): the engine turns a planar
// CAD face, or a cut plane through the body, into the 2D domain and meshes it
// with Netgen as triangles. Called through web/src/lib/planeBasis.ts, as the
// app calls it.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  extrudedProfilesStep,
  plateWithHoleStep,
  prismStep,
} from "../../../examples/gallery/step-prism.mjs";
import {
  meshPlaneBasis,
  meshPlaneBasisBodies,
} from "../../src/lib/planeBasis.ts";
import { faceWhere } from "../support/cad-faces.mjs";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine } from "../support/wasm.mjs";

// The mesh options the worker sends generate_fem_mesh, at a test size.
const MESH = {
  max_element_size: 5,
  min_element_size: 0,
  grading: 0.3,
  elementsperedge: 2,
  elementspercurve: 2,
  optsteps_2d: 3,
};

async function engineWith(step) {
  const engine = await loadEngine();
  const tessellation = engine.tessellate_step(
    new TextEncoder().encode(step),
    TESSELLATION_OPTIONS,
  );
  return { engine, tessellation };
}

// The message of what `call` throws: a C++ exception through the engine's
// getExceptionMessage, a JavaScript error as it is.
function refusalOf(engine, call) {
  try {
    call();
  } catch (error) {
    if (error instanceof Error) return error.message;
    return String(engine.getExceptionMessage(error));
  }
  return null;
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

const vertex = ({ vertices }, i) => [
  vertices[3 * i],
  vertices[3 * i + 1],
  vertices[3 * i + 2],
];
const uvOf = ({ uv }, i) => [uv[2 * i], uv[2 * i + 1]];

function expectVector(actual, expected) {
  expect(actual).toHaveLength(3);
  for (let k = 0; k < 3; k++) expect(actual[k]).toBeCloseTo(expected[k], 12);
}

// Twice the signed area of triangle t in the plane's (u, v) coordinates.
function signedArea2(mesh, t) {
  const [a, b, c] = [0, 1, 2].map((k) => uvOf(mesh, mesh.triangles[3 * t + k]));
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function domainArea(mesh) {
  let sum = 0;
  for (let t = 0; t < mesh.triangles.length / 3; t++)
    sum += signedArea2(mesh, t) / 2;
  return sum;
}

const edgesOf = ({ boundaryEdges }) =>
  Array.from({ length: boundaryEdges.length / 3 }, (_, e) => ({
    a: boundaryEdges[3 * e],
    b: boundaryEdges[3 * e + 1],
    face: boundaryEdges[3 * e + 2],
  }));

// Total boundary length per source CAD face.
function lengthByFace(mesh) {
  const lengths = new Map();
  for (const { a, b, face } of edgesOf(mesh)) {
    const [p, q] = [uvOf(mesh, a), uvOf(mesh, b)];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    lengths.set(face, (lengths.get(face) ?? 0) + length);
  }
  return new Map([...lengths].sort(([f], [g]) => f - g));
}

// Every side of every triangle, as the triangle runs it.
function* triangleSides(mesh) {
  for (let t = 0; t < mesh.triangles.length / 3; t++)
    for (let k = 0; k < 3; k++) {
      const from = mesh.triangles[3 * t + k];
      const to = mesh.triangles[3 * t + ((k + 1) % 3)];
      yield { t, from, to, key: `${Math.min(from, to)}:${Math.max(from, to)}` };
    }
}

// The connected pieces of the domain: triangles joined through shared edges.
function pieceCount(mesh) {
  const n = mesh.triangles.length / 3;
  const parent = Array.from({ length: n }, (_, t) => t);
  const find = (t) => (parent[t] === t ? t : (parent[t] = find(parent[t])));
  const byEdge = new Map();
  for (const { t, key } of triangleSides(mesh)) {
    const other = byEdge.get(key);
    if (other === undefined) byEdge.set(key, t);
    else parent[find(other)] = find(t);
  }
  return new Set(Array.from({ length: n }, (_, t) => find(t))).size;
}

// Everything every plane-basis mesh must hold, whatever its basis.
function expectWellFormed(mesh) {
  const { origin, u, v, normal } = mesh.frame;
  for (const axis of [u, v, normal]) expect(dot(axis, axis)).toBeCloseTo(1, 12);
  expect(dot(u, v)).toBeCloseTo(0, 12);
  expect(dot(u, normal)).toBeCloseTo(0, 12);
  const uCrossV = cross(u, v);
  for (let k = 0; k < 3; k++) expect(uCrossV[k]).toBeCloseTo(normal[k], 12);

  const n = mesh.vertices.length / 3;
  expect(mesh.uv.length).toBe(2 * n);
  for (let i = 0; i < n; i++) {
    const offset = sub(vertex(mesh, i), origin);
    // Every vertex lies in the plane, at its (u, v) coordinates.
    expect(Math.abs(dot(offset, normal))).toBeLessThan(1e-6);
    expect(dot(offset, u)).toBeCloseTo(mesh.uv[2 * i], 6);
    expect(dot(offset, v)).toBeCloseTo(mesh.uv[2 * i + 1], 6);
  }
  // Counter-clockwise about the normal, so the solver sees positive areas.
  for (let t = 0; t < mesh.triangles.length / 3; t++)
    expect(signedArea2(mesh, t)).toBeGreaterThan(0);

  // The boundary edges are exactly the edges one triangle uses, each run
  // with the domain on its left, as its triangle runs it.
  const uses = new Map();
  for (const { from, key } of triangleSides(mesh))
    uses.set(key, { count: (uses.get(key)?.count ?? 0) + 1, from });
  const open = [...uses].filter(([, use]) => use.count === 1);
  const edges = edgesOf(mesh);
  expect(edges.length).toBe(open.length);
  for (const { a, b, face } of edges) {
    const use = uses.get(`${Math.min(a, b)}:${Math.max(a, b)}`);
    expect(use?.count).toBe(1);
    expect(use?.from).toBe(a);
    expect(face).toBeGreaterThan(0);
  }
}

// A plate 100 × 100 × 5 mm with a Ø20 mm hole, centred on the z axis
// (plateWithHoleStep): faces 1–4 the sides y = −50, x = 50, y = 50, x = −50,
// 5 the hole, 6 the bottom z = 0, 7 the top z = 5.
const HOLE = 10;
const HALF = 50;
const THICK = 5;
const PLATE_AREA = (2 * HALF) ** 2 - Math.PI * HOLE ** 2;

describe("a plate with a hole", () => {
  let engine;
  let tessellation;
  beforeAll(async () => {
    ({ engine, tessellation } = await engineWith(
      plateWithHoleStep(HOLE, HALF, THICK, "plate with a hole"),
    ));
  });
  const top = () => faceWhere(tessellation, (_x, _y, z) => z > THICK - 1e-6);
  const hole = () =>
    faceWhere(
      tessellation,
      (x, y) => Math.abs(Math.hypot(x, y) - HOLE) < 1e-3 * HOLE,
    );
  const side = (axis, sign) =>
    faceWhere(
      tessellation,
      (x, y) => Math.abs((axis === 0 ? x : y) - sign * HALF) < 1e-6,
    );

  test("a planar face basis: the face is the domain, its rim names the side faces", () => {
    const mesh = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "face", face: top() },
      mesh: MESH,
    });
    expectWellFormed(mesh);
    expectVector(mesh.frame.normal, [0, 0, 1]);
    expectVector(mesh.frame.origin, [0, 0, THICK]);
    // The hole is a polygon inscribed in the circle.
    expect(Math.abs(domainArea(mesh) - PLATE_AREA) / PLATE_AREA).toBeLessThan(
      2e-3,
    );
    const lengths = lengthByFace(mesh);
    expect([...lengths.keys()]).toEqual(
      [side(1, -1), side(0, 1), side(1, 1), side(0, -1), hole()].sort(
        (a, b) => a - b,
      ),
    );
    for (const face of [side(1, -1), side(0, 1), side(1, 1), side(0, -1)])
      expect(lengths.get(face)).toBeCloseTo(2 * HALF, 9);
    // The hole is meshed as an inscribed polygon of about 2πa / h sides.
    expect(lengths.get(hole()) / (2 * Math.PI * HOLE)).toBeGreaterThan(0.98);
    expect(lengths.get(hole()) / (2 * Math.PI * HOLE)).toBeLessThanOrEqual(1);
    // The plate is a prism along the face normal.
    expect(mesh.depth).toBeCloseTo(THICK, 9);
  });

  // KOF-635: a quadratic triangle's midpoint on the hole lies on the circle,
  // and on a straight side at the middle of its chord; every boundary edge,
  // on a face basis and on a cut plane, has its point.
  test("each boundary edge has its midpoint on its CAD edge", () => {
    for (const basis of [
      { kind: "face", face: top() },
      { kind: "plane", origin: [0, 0, THICK / 2], normal: [0, 0, 1] },
    ]) {
      const mesh = meshPlaneBasis(engine, { body: 1, basis, mesh: MESH });
      const point = (array, k) => [0, 1, 2].map((i) => array[3 * k + i]);
      const midpoints = new Map();
      for (let e = 0; e < mesh.edgeSegments.length / 2; e++) {
        const [a, b] = [mesh.edgeSegments[2 * e], mesh.edgeSegments[2 * e + 1]];
        midpoints.set(
          `${Math.min(a, b)} ${Math.max(a, b)}`,
          point(mesh.edgeMidpoints, e),
        );
      }
      let onHole = 0;
      for (let e = 0; e < mesh.boundaryEdges.length / 3; e++) {
        const [a, b] = [
          mesh.boundaryEdges[3 * e],
          mesh.boundaryEdges[3 * e + 1],
        ];
        const at = midpoints.get(`${Math.min(a, b)} ${Math.max(a, b)}`);
        expect(at).toBeDefined();
        const [p, q] = [point(mesh.vertices, a), point(mesh.vertices, b)];
        if (mesh.boundaryEdges[3 * e + 2] === hole()) {
          onHole++;
          expect(Math.abs(Math.hypot(at[0], at[1]) - HOLE)).toBeLessThan(
            1e-9 * HOLE,
          );
          // Off the chord's middle by the arc's sagitta.
          const middle = [0, 1].map((i) => (p[i] + q[i]) / 2);
          expect(
            Math.hypot(at[0] - middle[0], at[1] - middle[1]),
          ).toBeGreaterThan(1e-3);
        } else
          for (const i of [0, 1, 2])
            expect(Math.abs(at[i] - (p[i] + q[i]) / 2)).toBeLessThan(
              1e-9 * HALF,
            );
      }
      expect(onHole).toBeGreaterThan(8);
    }
  });

  test("a cut plane gives the same domain and the same edge → face map as the face basis", () => {
    const face = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "face", face: top() },
      mesh: MESH,
    });
    const cut = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "plane", origin: [7, -3, THICK / 2], normal: [0, 0, 2] },
      mesh: MESH,
    });
    expectWellFormed(cut);
    expectVector(cut.frame.origin, [0, 0, THICK / 2]);
    for (const axis of ["u", "v", "normal"])
      expectVector(cut.frame[axis], face.frame[axis]);
    expect(domainArea(cut)).toBeCloseTo(domainArea(face), 6);
    const faceLengths = lengthByFace(face);
    const cutLengths = lengthByFace(cut);
    expect([...cutLengths.keys()]).toEqual([...faceLengths.keys()]);
    for (const [id, length] of faceLengths)
      expect(cutLengths.get(id)).toBeCloseTo(length, 6);
    expect(cut.depth).toBeCloseTo(THICK, 9);
  });

  test("a cut across the hole gives two pieces, and no depth: the plate is no prism along x", () => {
    const mesh = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "plane", origin: [0, 0, 0], normal: [1, 0, 0] },
      mesh: MESH,
    });
    expectWellFormed(mesh);
    expect(pieceCount(mesh)).toBe(2);
    expect(domainArea(mesh)).toBeCloseTo(2 * (HALF - HOLE) * THICK, 6);
    const lengths = lengthByFace(mesh);
    const bottom = faceWhere(tessellation, (_x, _y, z) => z < 1e-6);
    expect(lengths.get(hole())).toBeCloseTo(2 * THICK, 6);
    expect(lengths.get(side(1, -1))).toBeCloseTo(THICK, 6);
    expect(lengths.get(side(1, 1))).toBeCloseTo(THICK, 6);
    expect(lengths.get(bottom)).toBeCloseTo(2 * (HALF - HOLE), 6);
    expect(lengths.get(top())).toBeCloseTo(2 * (HALF - HOLE), 6);
    expect(lengths.size).toBe(5);
    expect(mesh.depth).toBeNull();
  });

  test("a cut along the hole's seam names the hole on both sides", () => {
    // The hole's cylinder is seamed at +x: the plane y = 0 runs along that
    // edge of the body, which lies on the hole face alone.
    const mesh = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "plane", origin: [0, 0, 0], normal: [0, 1, 0] },
      mesh: MESH,
    });
    expectWellFormed(mesh);
    expect(pieceCount(mesh)).toBe(2);
    const lengths = lengthByFace(mesh);
    expect(lengths.get(hole())).toBeCloseTo(2 * THICK, 6);
    expect(lengths.get(side(0, 1))).toBeCloseTo(THICK, 6);
    expect(lengths.get(side(0, -1))).toBeCloseTo(THICK, 6);
    expect(lengths.size).toBe(5);
  });

  test("the body's element size and face refinements reach the 2D mesh", () => {
    const basis = { kind: "face", face: top() };
    const coarse = meshPlaneBasis(engine, { body: 1, basis, mesh: MESH });
    const bodySized = meshPlaneBasis(engine, {
      body: 1,
      basis,
      mesh: { ...MESH, solid_max_sizes: [2.5] },
    });
    expect(bodySized.triangles.length).toBeGreaterThan(
      2 * coarse.triangles.length,
    );

    const holeEdges = (mesh) =>
      edgesOf(mesh).filter(({ face }) => face === hole()).length;
    const sideEdges = (mesh) =>
      edgesOf(mesh).filter(({ face }) => face === side(0, 1)).length;
    const holeRefined = meshPlaneBasis(engine, {
      body: 1,
      basis,
      mesh: { ...MESH, face_max_sizes: [{ face: hole(), max_size: 0.5 }] },
    });
    expect(holeEdges(holeRefined)).toBeGreaterThan(
      0.9 * ((2 * Math.PI * HOLE) / 0.5),
    );
    expect(holeEdges(holeRefined)).toBeGreaterThan(5 * holeEdges(coarse));
    expect(sideEdges(holeRefined)).toBe(sideEdges(coarse));

    const cutHoleRefined = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "plane", origin: [0, 0, THICK / 2], normal: [0, 0, 1] },
      mesh: { ...MESH, face_max_sizes: [{ face: hole(), max_size: 0.5 }] },
    });
    // The same refinement, give or take Netgen's rounding on each piece of
    // the circle (the section splits it in two).
    expect(
      Math.abs(holeEdges(cutHoleRefined) - holeEdges(holeRefined)),
    ).toBeLessThanOrEqual(2);

    // A size on the basis face itself sizes the whole domain.
    const faceRefined = meshPlaneBasis(engine, {
      body: 1,
      basis,
      mesh: { ...MESH, face_max_sizes: [{ face: top(), max_size: 2.5 }] },
    });
    expect(faceRefined.triangles.length).toBeGreaterThan(
      2 * coarse.triangles.length,
    );
  });

  test("a curved face is an error naming it", () => {
    expect(
      refusalOf(engine, () =>
        meshPlaneBasis(engine, {
          body: 1,
          basis: { kind: "face", face: hole() },
          mesh: MESH,
        }),
      ),
    ).toMatch(new RegExp(`face ${hole()} of body 1 is not planar`));
  });

  test("a plane that misses the body is an error naming it", () => {
    expect(
      refusalOf(engine, () =>
        meshPlaneBasis(engine, {
          body: 1,
          basis: { kind: "plane", origin: [0, 0, 20], normal: [0, 0, 1] },
          mesh: MESH,
        }),
      ),
    ).toMatch(/the plane z = 20 mm misses body 1/);
  });

  test("a plane on a face of the body is an error naming the face", () => {
    expect(
      refusalOf(engine, () =>
        meshPlaneBasis(engine, {
          body: 1,
          basis: { kind: "plane", origin: [0, 0, THICK], normal: [0, 0, 1] },
          mesh: MESH,
        }),
      ),
    ).toMatch(
      new RegExp(`the plane z = ${THICK} mm lies on face ${top()} of body 1`),
    );
  });

  test("a body or face that does not exist is an error naming it", () => {
    expect(
      refusalOf(engine, () =>
        meshPlaneBasis(engine, {
          body: 2,
          basis: { kind: "face", face: top() },
          mesh: MESH,
        }),
      ),
    ).toMatch(/body 2 does not exist: the geometry has bodies 1 to 1/);
    expect(
      refusalOf(engine, () =>
        meshPlaneBasis(engine, {
          body: 1,
          basis: { kind: "face", face: 99 },
          mesh: MESH,
        }),
      ),
    ).toMatch(/face 99 does not exist: the geometry has faces 1 to 7/);
  });
});

describe("a face of another body", () => {
  test("is an error naming the face and both bodies", async () => {
    const square = (x0) => ({
      outer: [
        { type: "line", to: [x0 + 10, 0] },
        { type: "line", to: [x0 + 10, 10] },
        { type: "line", to: [x0, 10] },
        { type: "line", to: [x0, 0] },
      ],
      holes: [],
    });
    const { engine, tessellation } = await engineWith(
      extrudedProfilesStep([square(0), square(20)], 5, "two blocks"),
    );
    const otherTop = faceWhere(
      tessellation,
      (x, _y, z) => x > 15 && z > 5 - 1e-6,
    );
    expect(
      refusalOf(engine, () =>
        meshPlaneBasis(engine, {
          body: 1,
          basis: { kind: "face", face: otherTop },
          mesh: MESH,
        }),
      ),
    ).toMatch(
      new RegExp(`face ${otherTop} is a face of body 2, not of body 1`),
    );
  });
});

// A U-shaped bracket 60 × 40 mm in the xy plane, its legs 15 mm wide, extruded
// 20 mm along z.
describe("a U-shaped bracket", () => {
  let engine;
  let tessellation;
  beforeAll(async () => {
    ({ engine, tessellation } = await engineWith(
      prismStep(
        [
          [0, 0],
          [60, 0],
          [60, 40],
          [45, 40],
          [45, 10],
          [15, 10],
          [15, 40],
          [0, 40],
        ],
        20,
        "U bracket",
      ),
    ));
  });

  test("a cut through both legs gives two pieces and no depth", () => {
    const mesh = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "plane", origin: [30, 25, 0], normal: [0, 1, 0] },
      mesh: MESH,
    });
    expectWellFormed(mesh);
    expect(pieceCount(mesh)).toBe(2);
    expect(domainArea(mesh)).toBeCloseTo(2 * 15 * 20, 6);
    // Each leg's section is bounded by its two side faces and both caps.
    expect(lengthByFace(mesh).size).toBe(6);
    expect(mesh.depth).toBeNull();
  });

  test("its cap is a non-convex face basis, with the extrusion as its depth", () => {
    const cap = faceWhere(tessellation, (_x, _y, z) => z < 1e-6);
    const mesh = meshPlaneBasis(engine, {
      body: 1,
      basis: { kind: "face", face: cap },
      mesh: MESH,
    });
    expectWellFormed(mesh);
    expectVector(mesh.frame.normal, [0, 0, -1]);
    expect(domainArea(mesh)).toBeCloseTo(60 * 40 - 30 * 30, 6);
    expect(lengthByFace(mesh).size).toBe(8);
    expect(mesh.depth).toBeCloseTo(20, 9);
  });
});

// Two 10 × 10 × 5 mm blocks touching at x = 10: imprinted on import, so they
// share the face there. Bodies with bases in one plane mesh as one domain
// (KOF-522): the triangles of both meet at shared nodes along the interface.
describe("two touching blocks in one plane", () => {
  let engine;
  let tessellation;
  const block = (x0) => ({
    outer: [
      { type: "line", to: [x0 + 10, 0] },
      { type: "line", to: [x0 + 10, 10] },
      { type: "line", to: [x0, 10] },
      { type: "line", to: [x0, 0] },
    ],
    holes: [],
  });
  beforeAll(async () => {
    ({ engine, tessellation } = await engineWith(
      extrudedProfilesStep([block(0), block(10)], 5, "two touching blocks"),
    ));
  });
  const topOf = (left) =>
    faceWhere(
      tessellation,
      (x, _y, z) => z > 5 - 1e-6 && (left ? x < 10 + 1e-6 : x > 10 - 1e-6),
    );
  const interfaceFace = () =>
    faceWhere(tessellation, (x) => Math.abs(x - 10) < 1e-6);

  // Every triangle's body, and the area each body's triangles cover.
  function expectJoined(mesh, perBody) {
    expectWellFormed(mesh);
    expect(pieceCount(mesh)).toBe(1);
    expect(mesh.triangleBodies).toHaveLength(mesh.triangles.length / 3);
    const area = new Map();
    for (let t = 0; t < mesh.triangles.length / 3; t++) {
      const body = mesh.triangleBodies[t];
      area.set(body, (area.get(body) ?? 0) + signedArea2(mesh, t) / 2);
    }
    expect([...area.keys()].sort()).toEqual([1, 2]);
    expect(area.get(1)).toBeCloseTo(perBody, 6);
    expect(area.get(2)).toBeCloseTo(perBody, 6);
    // The interface is inside the domain: no boundary edge lies on it.
    expect(edgesOf(mesh).some(({ face }) => face === interfaceFace())).toBe(
      false,
    );
  }

  test("their top faces mesh together, sharing the nodes along the interface", () => {
    const mesh = meshPlaneBasisBodies(engine, {
      bodies: [
        { body: 1, basis: { kind: "face", face: topOf(true) } },
        { body: 2, basis: { kind: "face", face: topOf(false) } },
      ],
      mesh: MESH,
    });
    expectJoined(mesh, 100);
    expect(mesh.depth).toBeCloseTo(5, 9);
  });

  test("one cut plane through both meshes them together", () => {
    const plane = { kind: "plane", origin: [0, 0, 2.5], normal: [0, 0, 1] };
    const mesh = meshPlaneBasisBodies(engine, {
      bodies: [
        { body: 1, basis: plane },
        { body: 2, basis: plane },
      ],
      mesh: MESH,
    });
    expectJoined(mesh, 100);
  });

  test("a cut plane across both, along x, keeps them joined", () => {
    const plane = { kind: "plane", origin: [0, 5, 0], normal: [0, 1, 0] };
    const mesh = meshPlaneBasisBodies(engine, {
      bodies: [
        { body: 1, basis: plane },
        { body: 2, basis: plane },
      ],
      mesh: MESH,
    });
    expectJoined(mesh, 50);
  });

  test("a face basis with a cut plane, or two planes, is refused", () => {
    expect(
      refusalOf(engine, () =>
        meshPlaneBasisBodies(engine, {
          bodies: [
            { body: 1, basis: { kind: "face", face: topOf(true) } },
            {
              body: 2,
              basis: { kind: "plane", origin: [0, 0, 2.5], normal: [0, 0, 1] },
            },
          ],
          mesh: MESH,
        }),
      ),
    ).toMatch(/one kind of basis/);
    expect(
      refusalOf(engine, () =>
        meshPlaneBasisBodies(engine, {
          bodies: [
            {
              body: 1,
              basis: { kind: "plane", origin: [0, 0, 1], normal: [0, 0, 1] },
            },
            {
              body: 2,
              basis: { kind: "plane", origin: [0, 0, 2], normal: [0, 0, 1] },
            },
          ],
          mesh: MESH,
        }),
      ),
    ).toMatch(/one cut plane/);
  });

  test("faces in two planes are refused, naming them", () => {
    const bottomRight = faceWhere(
      tessellation,
      (x, _y, z) => z < 1e-6 && x > 10 - 1e-6,
    );
    expect(
      refusalOf(engine, () =>
        meshPlaneBasisBodies(engine, {
          bodies: [
            { body: 1, basis: { kind: "face", face: topOf(true) } },
            { body: 2, basis: { kind: "face", face: bottomRight } },
          ],
          mesh: MESH,
        }),
      ),
    ).toMatch(new RegExp(`face ${bottomRight} of body 2 is not in the plane`));
  });
});
