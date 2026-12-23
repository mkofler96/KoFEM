// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Repairing faces Netgen cannot mesh (KOF-600). A sliver where fillets meet is
// too narrow for any element, and removing it can't close the gap: defeaturing
// extends the faces around it, and a fillet doesn't extend. repair_faces
// collapses such a strip onto one of its long edges instead, the way Netgen's
// OCCGeometry::HealGeometry fixes strip faces (OCCT ShapeFix_FixSmallFace), and
// removes the narrow faces that aren't strips.
//
// tube_sliver_ring.step is tube.stp with two face splits 0.01 mm apart across
// its outer cylinder: a 0.01 mm ring between two wide cylinder faces.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { loadEngine } from "../support/wasm.mjs";

const TESSELLATION = JSON.stringify({
  deflection_relative: 0.001,
  angular_deflection: 0.5,
  format: "step",
});
const RING = 0.01; // mm
// The widest face the app offers to heal: the minimum element size below.
const MAX_WIDTH = 0.5; // mm

const OPTIONS = JSON.stringify({
  max_element_size: 5,
  min_element_size: 0.5,
  grading: 0.3,
  second_order: false,
  elementsperedge: 2,
  elementspercurve: 2,
  optsteps_2d: 3,
  optsteps_3d: 3,
});

const SLIVER_RING = new URL(
  "../../../test_files/tube_sliver_ring.step",
  import.meta.url,
);

// Enclosed volume of a closed tessellation, V = (1/6) Σ a·(b×c).
function volume({ vertices, triangles }) {
  let six = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => 3 * triangles[t + k]);
    six +=
      vertices[a] *
        (vertices[b + 1] * vertices[c + 2] -
          vertices[b + 2] * vertices[c + 1]) -
      vertices[a + 1] *
        (vertices[b] * vertices[c + 2] - vertices[b + 2] * vertices[c]) +
      vertices[a + 2] *
        (vertices[b] * vertices[c + 1] - vertices[b + 1] * vertices[c]);
  }
  return Math.abs(six) / 6;
}

const message = (engine, error) =>
  typeof error === "number"
    ? engine.getExceptionMessage(error).join(": ")
    : String(error?.message ?? error);

describe("a sliver Netgen cannot mesh is healed, and the part meshes", () => {
  let ring = null;
  let before = null;
  let healed = null;
  let remeshed = null;
  let method = null;

  beforeAll(async () => {
    const engine = await loadEngine();
    before = engine.tessellate_step(
      new Uint8Array(readFileSync(SLIVER_RING)),
      TESSELLATION,
    );
    const failed = engine.generate_fem_mesh(OPTIONS);
    if (!("overlaps" in failed))
      throw new Error(
        "the 0.01 mm ring meshed: the fixture no longer tests healing",
      );
    ring = Array.from(failed.overlaps[0].faceIds)[0];

    const repair = engine.repair_faces(
      JSON.stringify({ faceIds: [ring], maxWidth: MAX_WIDTH }),
    );
    method = { healed: [...repair.healed], removed: [...repair.removed] };
    healed = engine.tessellate_step(repair.bytes, TESSELLATION);
    remeshed = engine.generate_fem_mesh(OPTIONS);
  });

  test("the ring is a strip, so it is healed", () => {
    expect(method).toEqual({ healed: [ring], removed: [] });
  });

  test("the ring is gone and every other face stays", () => {
    expect(new Set(healed.triangleFaceIds).size).toBe(
      new Set(before.triangleFaceIds).size - 1,
    );
  });

  test("the part is still one body", () => {
    expect(healed.bodyCount).toBe(1);
  });

  test("the shape changes by no more than the ring", () => {
    // The ring is 0.01 mm of a cylinder of radius ~20 mm: at most its own
    // volume as a 0.01 mm band of the wall, and far less in practice.
    const band = 2 * Math.PI * 20 * RING * 10;
    expect(Math.abs(volume(healed) - volume(before))).toBeLessThan(band);
  });

  test("the part meshes after healing", () => {
    expect("overlaps" in remeshed).toBe(false);
    expect(remeshed.tetrahedra.length).toBeGreaterThan(0);
  });
});

// The face of tube.stp's outer cylinder (radius ~20 mm) spanning z from `from`.
function outerCylinderAbove(tessellation, from) {
  const { vertices, triangles, triangleFaceIds } = tessellation;
  const span = new Map();
  for (let tri = 0; tri < triangleFaceIds.length; tri++) {
    const face = triangleFaceIds[tri];
    const extent = span.get(face) ?? { low: Infinity, radius: Infinity };
    for (let corner = 0; corner < 3; corner++) {
      const at = 3 * triangles[3 * tri + corner];
      extent.low = Math.min(extent.low, vertices[at + 2]);
      extent.radius = Math.min(
        extent.radius,
        Math.hypot(vertices[at], vertices[at + 1]),
      );
    }
    span.set(face, extent);
  }
  const faces = [...span].filter(
    ([, extent]) => extent.radius > 19 && Math.abs(extent.low - from) < 1e-6,
  );
  if (faces.length !== 1)
    throw new Error(
      `expected one outer-cylinder face from z=${from}, found ${faces.length}`,
    );
  return faces[0][0];
}

// Two rings side by side share an edge. Healing one moves that edge onto the
// other ring, which then spans both widths: the engine checks the second ring
// with the edge it has after the first heal, and the doubled width still has
// to be within maxWidth (KOF-600; 1 of 14 fillet slivers of the part that
// started this sat next to another).
describe("slivers side by side", () => {
  let rings = null;
  let before = null;
  let healedOne = null;
  let healed = null;
  let remeshed = null;

  beforeAll(async () => {
    const engine = await loadEngine();
    const load = (bytes) => engine.tessellate_step(bytes, TESSELLATION);
    let step = new Uint8Array(
      readFileSync(new URL("../../../test_files/tube.stp", import.meta.url)),
    );
    let tessellation = load(step);
    for (const height of [30, 30 + RING, 30 + 2 * RING]) {
      step = engine.split_geometry(
        JSON.stringify({
          mode: "faces",
          origin: [0, 0, height],
          normal: [0, 0, 1],
          faceIds: [
            outerCylinderAbove(tessellation, height === 30 ? 0 : height - RING),
          ],
        }),
      ).bytes;
      tessellation = load(step);
    }
    before = tessellation;
    rings = [
      outerCylinderAbove(before, 30),
      outerCylinderAbove(before, 30 + RING),
    ];

    load(step);
    healedOne = load(
      engine.repair_faces(
        JSON.stringify({ faceIds: [rings[0]], maxWidth: MAX_WIDTH }),
      ).bytes,
    );
    load(step);
    healed = load(
      engine.repair_faces(
        JSON.stringify({ faceIds: rings, maxWidth: MAX_WIDTH }),
      ).bytes,
    );
    remeshed = engine.generate_fem_mesh(OPTIONS);
  });

  test("healing one leaves the other, as narrow as it is", () => {
    expect(new Set(healedOne.triangleFaceIds).size).toBe(
      new Set(before.triangleFaceIds).size - 1,
    );
  });

  test("healing both removes both and every other face stays", () => {
    expect(new Set(healed.triangleFaceIds).size).toBe(
      new Set(before.triangleFaceIds).size - 2,
    );
  });

  test("the part meshes after healing both", () => {
    expect("overlaps" in remeshed).toBe(false);
    expect(remeshed.tetrahedra.length).toBeGreaterThan(0);
  });
});

// A circular edge that starts past its circle's zero angle runs from u to
// u + 2π or less with u > 0, beyond the circle's period. OCCT's own strip test
// (ShapeAnalysis_CheckSmallFace::CheckStripEdges, 7.8.0) cuts such an edge at
// 2π and so compares the wrong parts of the two edges (KOF-600: face 2901 of
// the part that started this, an arc from 5.59 to 7.16 rad). Turning the zero
// angle of the ring's top circle a quarter turn gives its edge the range
// 3π/2 to 7π/2; the geometry stays the same.
describe("a strip whose edge runs past its circle's period", () => {
  let before = null;
  let healed = null;
  let remeshed = null;

  beforeAll(async () => {
    const engine = await loadEngine();
    const step = readFileSync(SLIVER_RING, "utf8");
    // #80 is the circle at z = 30.01, the ring's top edge; #84 its zero angle.
    const zeroAngle = "#84 = DIRECTION('',(1.,0.,-0.));";
    if (
      !step.includes(zeroAngle) ||
      !step.includes("#81 = AXIS2_PLACEMENT_3D('',#82,#83,#84);")
    )
      throw new Error(
        "tube_sliver_ring.step changed: find the ring's top circle again",
      );
    const turned = new TextEncoder().encode(
      step.replace(zeroAngle, "#84 = DIRECTION('',(0.,1.,0.));"),
    );
    before = engine.tessellate_step(turned, TESSELLATION);
    const failed = engine.generate_fem_mesh(OPTIONS);
    if (!("overlaps" in failed))
      throw new Error(
        "the 0.01 mm ring meshed: the fixture no longer tests healing",
      );
    const ring = Array.from(failed.overlaps[0].faceIds);
    healed = engine.tessellate_step(
      engine.repair_faces(
        JSON.stringify({ faceIds: ring, maxWidth: MAX_WIDTH }),
      ).bytes,
      TESSELLATION,
    );
    remeshed = engine.generate_fem_mesh(OPTIONS);
  });

  test("the ring is healed and every other face stays", () => {
    expect(new Set(healed.triangleFaceIds).size).toBe(
      new Set(before.triangleFaceIds).size - 1,
    );
  });

  test("the part meshes after healing", () => {
    expect("overlaps" in remeshed).toBe(false);
    expect(remeshed.tetrahedra.length).toBeGreaterThan(0);
  });
});

// The faces of tube.stp's outer cylinder (radius ~20 mm) at most `height` tall.
function narrowOuterFaces(tessellation, height) {
  const { vertices, triangles, triangleFaceIds } = tessellation;
  const span = new Map();
  for (let tri = 0; tri < triangleFaceIds.length; tri++) {
    const face = triangleFaceIds[tri];
    const extent = span.get(face) ?? {
      low: Infinity,
      high: -Infinity,
      radius: Infinity,
    };
    for (let corner = 0; corner < 3; corner++) {
      const at = 3 * triangles[3 * tri + corner];
      extent.low = Math.min(extent.low, vertices[at + 2]);
      extent.high = Math.max(extent.high, vertices[at + 2]);
      extent.radius = Math.min(
        extent.radius,
        Math.hypot(vertices[at], vertices[at + 1]),
      );
    }
    span.set(face, extent);
  }
  return [...span]
    .filter(
      ([, extent]) => extent.radius > 19 && extent.high - extent.low <= height,
    )
    .map(([face]) => face);
}

// A sliver can be shorter than the width limit (KOF-600: face 3171 of the part
// that started this, 0.016 mm wide, no edge over 1.31 mm). Two cuts through the
// axis 0.01 rad apart split the ring into two half rings and two 0.2 mm pieces
// of it, all strips, each next to two others.
describe("strips shorter than the width limit", () => {
  const TURN = 0.01; // rad, so 0.2 mm of the ring at radius 20 mm
  let before = null;
  let pieces = null;
  let healed = null;
  let remeshed = null;

  beforeAll(async () => {
    const engine = await loadEngine();
    const load = (bytes) => engine.tessellate_step(bytes, TESSELLATION);
    let step = new Uint8Array(readFileSync(SLIVER_RING));
    let tessellation = load(step);
    for (const angle of [0, TURN]) {
      step = engine.split_geometry(
        JSON.stringify({
          mode: "faces",
          origin: [0, 0, 0],
          normal: [-Math.sin(angle), Math.cos(angle), 0],
          faceIds: narrowOuterFaces(tessellation, 2 * RING),
        }),
      ).bytes;
      tessellation = load(step);
    }
    before = tessellation;
    pieces = narrowOuterFaces(before, 2 * RING);
    healed = load(
      engine.repair_faces(
        JSON.stringify({ faceIds: pieces, maxWidth: MAX_WIDTH }),
      ).bytes,
    );
    remeshed = engine.generate_fem_mesh(OPTIONS);
  });

  test("the ring is cut into four strips", () => {
    expect(pieces.length).toBe(4);
  });

  test("all four are healed and every other face stays", () => {
    expect(new Set(healed.triangleFaceIds).size).toBe(
      new Set(before.triangleFaceIds).size - 4,
    );
  });

  test("the part meshes after healing", () => {
    expect("overlaps" in remeshed).toBe(false);
    expect(remeshed.tetrahedra.length).toBeGreaterThan(0);
  });
});

describe("repair_faces refuses what it cannot repair", () => {
  let engine = null;
  let bytes = null;

  beforeAll(async () => {
    engine = await loadEngine();
    bytes = new Uint8Array(readFileSync(SLIVER_RING));
  });

  function refusal(opts) {
    engine.tessellate_step(bytes, TESSELLATION);
    try {
      engine.repair_faces(JSON.stringify(opts));
    } catch (error) {
      return message(engine, error);
    }
    return null;
  }

  test("an unknown face", () => {
    expect(refusal({ faceIds: [999], maxWidth: MAX_WIDTH })).toContain("999");
  });

  test("no face at all", () => {
    expect(refusal({ faceIds: [], maxWidth: MAX_WIDTH })).toContain("no faces");
  });

  test("no width limit", () => {
    expect(refusal({ faceIds: [2] })).toContain("maxWidth");
  });

  test("a face wider than the limit, named with its width", () => {
    // Face 2 is the outer cylinder below the ring, 24 mm wide: repairing it
    // would change millimetres of the part, so it is refused, not flattened.
    const why = refusal({ faceIds: [2], maxWidth: MAX_WIDTH });
    expect(why).toContain("Face 2");
    expect(why).toMatch(/\d+(\.\d+)? mm wide/);
  });
});

// two_boxes.stp is two 20 x 10 x 10 mm boxes side by side. A cut through a
// corner of the first box's top face at a slight angle leaves a wedge, 0.9 mm
// at its base: narrow on average, but not a strip, since its base is wider
// than the limit. Two cuts 0.01 mm apart across the second box's top face
// leave a strip. One repair removes the wedge and heals the strip.
describe("a wedge and a strip: the wedge is removed, the strip healed", () => {
  const BASE = 0.9; // mm
  const STRIP = 0.01; // mm
  let wedge = null;
  let strip = null;
  let before = null;
  let method = null;
  let repaired = null;
  let remeshed = null;

  beforeAll(async () => {
    const engine = await loadEngine();
    const load = (bytes) => engine.tessellate_step(bytes, TESSELLATION);
    const split = (origin, normal, faceId) =>
      load(
        engine.split_geometry(
          JSON.stringify({ mode: "faces", origin, normal, faceIds: [faceId] }),
        ).bytes,
      );
    // Faces of the top (z = 10) with their x and y extents.
    const topFaces = (tessellation) => {
      const { vertices, triangles, triangleFaceIds } = tessellation;
      const extent = new Map();
      for (let tri = 0; tri < triangleFaceIds.length; tri++) {
        const face = triangleFaceIds[tri];
        const bounds = extent.get(face) ?? {
          z: Infinity,
          x: [Infinity, -Infinity],
          y: [Infinity, -Infinity],
        };
        for (let corner = 0; corner < 3; corner++) {
          const at = 3 * triangles[3 * tri + corner];
          bounds.z = Math.min(bounds.z, vertices[at + 2]);
          bounds.x = [
            Math.min(bounds.x[0], vertices[at]),
            Math.max(bounds.x[1], vertices[at]),
          ];
          bounds.y = [
            Math.min(bounds.y[0], vertices[at + 1]),
            Math.max(bounds.y[1], vertices[at + 1]),
          ];
        }
        extent.set(face, bounds);
      }
      return [...extent].filter(([, bounds]) => Math.abs(bounds.z - 10) < 1e-6);
    };
    const only = (faces, what) => {
      if (faces.length !== 1)
        throw new Error(`expected one ${what}, found ${faces.length}`);
      return faces[0][0];
    };

    let tessellation = load(
      new Uint8Array(
        readFileSync(
          new URL("../../../test_files/two_boxes.stp", import.meta.url),
        ),
      ),
    );
    const angle = Math.atan(BASE / 20);
    tessellation = split(
      [0, 0, 10],
      [-Math.sin(angle), Math.cos(angle), 0],
      only(
        topFaces(tessellation).filter(([, bounds]) => bounds.x[1] < 20 + 1e-6),
        "top face of the first box",
      ),
    );
    for (const y of [5, 5 + STRIP])
      tessellation = split(
        [30, y, 10],
        [0, 1, 0],
        only(
          topFaces(tessellation).filter(
            ([, bounds]) =>
              bounds.x[0] > 20 - 1e-6 && bounds.y[0] < y && bounds.y[1] > y,
          ),
          `top face of the second box across y = ${y}`,
        ),
      );
    before = tessellation;
    const tops = topFaces(tessellation);
    wedge = only(
      tops.filter(
        ([, bounds]) => bounds.x[1] < 20 + 1e-6 && bounds.y[1] < BASE + 1e-3,
      ),
      "wedge",
    );
    strip = only(
      tops.filter(([, bounds]) => bounds.y[1] - bounds.y[0] < STRIP + 1e-6),
      "strip",
    );

    const repair = engine.repair_faces(
      JSON.stringify({ faceIds: [wedge, strip], maxWidth: MAX_WIDTH }),
    );
    method = { healed: [...repair.healed], removed: [...repair.removed] };
    repaired = load(repair.bytes);
    remeshed = engine.generate_fem_mesh(OPTIONS);
  });

  test("the strip is healed and the wedge removed", () => {
    expect(method).toEqual({ healed: [strip], removed: [wedge] });
  });

  test("both are gone and every other face stays", () => {
    expect(new Set(repaired.triangleFaceIds).size).toBe(
      new Set(before.triangleFaceIds).size - 2,
    );
  });

  test("the boxes are still two bodies", () => {
    expect(repaired.bodyCount).toBe(2);
  });

  test("the volume is unchanged: both faces lay flat in the top", () => {
    expect(Math.abs(volume(repaired) - volume(before))).toBeLessThan(1e-3);
  });

  test("the boxes mesh after the repair", () => {
    expect("overlaps" in remeshed).toBe(false);
    expect(remeshed.tetrahedra.length).toBeGreaterThan(0);
  });
});
