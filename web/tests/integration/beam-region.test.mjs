// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Recognising a straight extruded region (KOF-547, part of the beam work of
// KOF-546): the engine's beam_region decides whether a body of the cached shape
// is a straight prism, two planar end faces joined by side faces that all run
// along one direction, and returns its axis, end faces and cross-section, or
// the reason it is not one. Every part is written here with the gallery's STEP
// writers, except the angle bracket, which is the example dataset's part split
// as examples/simulations/winkel.mjs splits it.

import { describe, expect, test } from "bun:test";
import {
  arc,
  circleLoop,
  extrudedProfileStep,
  line,
  prismStep,
  profileArea,
} from "../../../examples/gallery/step-prism.mjs";
import {
  line as meridianLine,
  revolvedSectorStep,
} from "../../../examples/gallery/step-revolve.mjs";
import winkel from "../../../examples/simulations/winkel.mjs";
import { meshPlaneBasis } from "../../src/lib/planeBasis.ts";
import { faceWhere } from "../support/cad-faces.mjs";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine } from "../support/wasm.mjs";

const encode = (step) => new TextEncoder().encode(step);

async function engineWith(step) {
  const engine = await loadEngine();
  const tessellation = engine.tessellate_step(
    encode(step),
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

function expectVector(actual, expected, digits = 9) {
  expect(actual).toHaveLength(3);
  for (let k = 0; k < 3; k++)
    expect(actual[k]).toBeCloseTo(expected[k], digits);
}

function expectRecognised(region) {
  if (!region.recognised)
    throw new Error(
      `expected a beam, refused: ${region.reason}: ${region.message}`,
    );
}

// Extruded parts (extrudedProfileStep) number the outer loop's sides, then
// each hole's sides, then the cap z = 0 and the cap z = depth.
function capsOf(profile) {
  const sides =
    profile.outer.length +
    profile.holes.reduce((sum, hole) => sum + hole.length, 0);
  return { bottom: sides + 1, top: sides + 2 };
}

describe("a 10 × 10 × 100 mm box", () => {
  // 100 mm along x, 10 mm in y and z: a prism along each axis, of which the
  // beam is the longest. Faces: 1 y = 0, 2 x = 100, 3 y = 10, 4 x = 0, 5 z = 0,
  // 6 z = 10.
  const BOX = prismStep(
    [
      [0, 0],
      [100, 0],
      [100, 10],
      [0, 10],
    ],
    10,
    "box",
  );

  test("is recognised along its long axis, through the centres of the 10 × 10 faces", async () => {
    const { engine } = await engineWith(BOX);
    const region = engine.beam_region(1);
    expectRecognised(region);
    expect(region.body).toBe(1);
    expect([region.startFace, region.endFace]).toEqual([2, 4]);
    expectVector(region.start, [100, 5, 5]);
    expectVector(region.end, [0, 5, 5]);
    expectVector(region.direction, [-1, 0, 0], 12);
    expect(region.length).toBeCloseTo(100, 9);
  });

  test("its section is the 10 × 10 end face, 10 mm across, slenderness 10", async () => {
    const { engine } = await engineWith(BOX);
    const region = engine.beam_region(1);
    expectRecognised(region);
    expect(region.sectionFace).toBe(region.startFace);
    expect(region.sectionArea).toBeCloseTo(100, 9);
    // The longer side of the section's smallest bounding rectangle.
    expect(region.sectionSize).toBeCloseTo(10, 6);
    expect(region.slenderness).toBeCloseTo(10, 6);
  });

  test("is recognised when one end's outline has more vertices than the other's", async () => {
    // A cut across the side y = 0 from (50, 0, 0) to (100, 0, 5) splits that
    // face in two and puts a vertex on the end x = 100 alone: both ends are
    // still the same 10 × 10 square.
    const { engine } = await engineWith(BOX);
    const { bytes } = engine.split_geometry(
      JSON.stringify({
        mode: "faces",
        origin: [50, 0, 0],
        normal: [-1, 0, 10],
        faceIds: [1],
      }),
    );
    const tessellation = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    const far = faceWhere(tessellation, (x) => near(x, 100));
    const origin = faceWhere(tessellation, (x) => near(x, 0));
    const region = engine.beam_region(1);
    expectRecognised(region);
    expect(new Set([region.startFace, region.endFace])).toEqual(
      new Set([far, origin]),
    );
    expect(region.length).toBeCloseTo(100, 9);
  });

  test("is refused when an end is split into two faces", async () => {
    // A cut at y = 5 across the end x = 100 alone leaves that end as two
    // faces in one plane.
    const { engine } = await engineWith(BOX);
    const { bytes } = engine.split_geometry(
      JSON.stringify({
        mode: "faces",
        origin: [100, 5, 5],
        normal: [0, 1, 0],
        faceIds: [2],
      }),
    );
    const tessellation = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    const halves = [
      faceWhere(tessellation, (x, y) => near(x, 100) && y < 5 + 1e-6),
      faceWhere(tessellation, (x, y) => near(x, 100) && y > 5 - 1e-6),
    ];
    const region = engine.beam_region(1);
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("end_split");
    expect(halves).toContain(region.face);
    expect(region.message).toMatch(/end is split into several faces/);
  });

  test("the section face is a planar face the 2D mesher takes", async () => {
    const { engine } = await engineWith(BOX);
    const region = engine.beam_region(1);
    expectRecognised(region);
    const mesh = meshPlaneBasis(engine, {
      body: region.body,
      basis: { kind: "face", face: region.sectionFace },
      mesh: {
        max_element_size: 2,
        min_element_size: 0,
        grading: 0.3,
        elementsperedge: 2,
        elementspercurve: 2,
        optsteps_2d: 3,
      },
    });
    expect(mesh.triangles.length).toBeGreaterThan(0);
    let area = 0;
    for (let t = 0; t < mesh.triangles.length / 3; t++) {
      const [a, b, c] = [0, 1, 2].map((k) => mesh.triangles[3 * t + k]);
      const [ua, va] = [mesh.uv[2 * a], mesh.uv[2 * a + 1]];
      const [ub, vb] = [mesh.uv[2 * b], mesh.uv[2 * b + 1]];
      const [uc, vc] = [mesh.uv[2 * c], mesh.uv[2 * c + 1]];
      area += ((ub - ua) * (vc - va) - (vb - va) * (uc - ua)) / 2;
    }
    expect(area).toBeCloseTo(region.sectionArea, 6);
    expectVector(
      mesh.frame.normal,
      region.direction.map((c) => -c),
      12,
    );
  });
});

describe("standard sections", () => {
  test("a circular tube is recognised between its two annular ends", async () => {
    // Ø12 × 2 mm tube, 120 mm long. Faces: 1 outer cylinder, 2 bore,
    // 3 end z = 0, 4 end z = 120.
    const profile = {
      outer: circleLoop([0, 0], 6, true),
      holes: [circleLoop([0, 0], 4, false)],
    };
    const { engine } = await engineWith(
      extrudedProfileStep(profile, 120, "tube"),
    );
    const region = engine.beam_region(1);
    expectRecognised(region);
    const { bottom, top } = capsOf(profile);
    expect([region.startFace, region.endFace]).toEqual([bottom, top]);
    expectVector(region.direction, [0, 0, 1], 12);
    expectVector(region.start, [0, 0, 0]);
    expectVector(region.end, [0, 0, 120]);
    expect(region.sectionArea).toBeCloseTo(Math.PI * (36 - 16), 9);
    // The outline is sampled within a chord tolerance: its width is the
    // diameter to well under a micrometre.
    expect(Math.abs(region.sectionSize - 12)).toBeLessThan(1e-3);
    expect(Math.abs(region.slenderness - 10)).toBeLessThan(1e-3);
  });

  test("a square bar turned 45° is 10 mm across, not its 14.1 mm diagonal", async () => {
    const corner = 5 * Math.SQRT2;
    const { engine } = await engineWith(
      prismStep(
        [
          [corner, 0],
          [0, corner],
          [-corner, 0],
          [0, -corner],
        ],
        100,
        "turned square bar",
      ),
    );
    const region = engine.beam_region(1);
    expectRecognised(region);
    expect(region.sectionSize).toBeCloseTo(10, 6);
    expect(region.slenderness).toBeCloseTo(10, 6);
  });

  test("an I-section is recognised, its section as deep as the I", async () => {
    // 50 mm wide flanges 5 mm thick, a 4 mm web, 60 mm deep, 300 mm long.
    const profile = {
      outer: [
        line([50, 0]),
        line([50, 5]),
        line([27, 5]),
        line([27, 55]),
        line([50, 55]),
        line([50, 60]),
        line([0, 60]),
        line([0, 55]),
        line([23, 55]),
        line([23, 5]),
        line([0, 5]),
        line([0, 0]),
      ],
      holes: [],
    };
    const { engine } = await engineWith(
      extrudedProfileStep(profile, 300, "I-section"),
    );
    const region = engine.beam_region(1);
    expectRecognised(region);
    const { bottom, top } = capsOf(profile);
    expect([region.startFace, region.endFace]).toEqual([bottom, top]);
    expectVector(region.start, [25, 30, 0]);
    expectVector(region.end, [25, 30, 300]);
    expect(region.length).toBeCloseTo(300, 9);
    expect(region.sectionArea).toBeCloseTo(profileArea(profile), 9);
    expect(region.sectionSize).toBeCloseTo(60, 6);
    expect(region.slenderness).toBeCloseTo(5, 6);
  });

  test("an extruded C-section with a hole is recognised, the hole in its ends", async () => {
    // A 40 × 40 mm C with 8 mm flanges and a 10 mm web, a Ø4 bore along the
    // web, 200 mm long.
    const profile = {
      outer: [
        line([40, 0]),
        line([40, 8]),
        line([10, 8]),
        line([10, 32]),
        line([40, 32]),
        line([40, 40]),
        line([0, 40]),
        line([0, 0]),
      ],
      holes: [circleLoop([5, 20], 2, false)],
    };
    const { engine } = await engineWith(
      extrudedProfileStep(profile, 200, "C-section with a hole"),
    );
    const region = engine.beam_region(1);
    expectRecognised(region);
    const { bottom, top } = capsOf(profile);
    expect([region.startFace, region.endFace]).toEqual([bottom, top]);
    expectVector(region.direction, [0, 0, 1], 12);
    expect(region.length).toBeCloseTo(200, 9);
    expect(region.sectionArea).toBeCloseTo(profileArea(profile), 9);
    expect(region.sectionSize).toBeCloseTo(40, 6);
    expect(region.slenderness).toBeCloseTo(5, 6);
  });
});

describe("the angle bracket split into a junction and two arms", () => {
  // examples/simulations/winkel.mjs: the bottom arm x ∈ [0, 100], y ∈ [0, 10],
  // the upright x ∈ [90, 100], y ∈ [0, 100], z ∈ [0, 10], cut at x = 85 and
  // y = 15 into the bottom arm, the corner and the upright.
  async function splitBracket() {
    const { recipe } = winkel["junction-regions"];
    const engine = await loadEngine();
    let tessellation = engine.tessellate_step(
      encode(recipe.step()),
      TESSELLATION_OPTIONS,
    );
    for (const split of recipe.splits) {
      const { bytes } = engine.split_geometry(
        JSON.stringify({
          mode: split.mode,
          origin: split.origin,
          normal: split.normal,
        }),
      );
      tessellation = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
    }
    expect(tessellation.bodyCount).toBe(3);
    return { engine, tessellation };
  }

  const near = (a, b) => Math.abs(a - b) < 1e-6;

  // The body a face belongs to, read off its display triangles.
  function bodyOf(tessellation, face) {
    const triangle = Array.from(tessellation.triangleFaceIds).indexOf(face);
    return tessellation.triangleBodyIds[triangle];
  }

  test("the bottom arm runs from the clamped end to the cut at x = 85", async () => {
    const { engine, tessellation } = await splitBracket();
    const clamped = faceWhere(tessellation, (x) => near(x, 0));
    const cut = faceWhere(tessellation, (x, y) => near(x, 85) && y < 10 + 1e-6);
    const body = bodyOf(tessellation, clamped);
    const region = engine.beam_region(body);
    expectRecognised(region);
    expect(new Set([region.startFace, region.endFace])).toEqual(
      new Set([clamped, cut]),
    );
    expect(region.length).toBeCloseTo(85, 6);
    expectVector(
      region.startFace === clamped ? region.start : region.end,
      [0, 5, 5],
      6,
    );
    expect(region.sectionArea).toBeCloseTo(100, 6);
    expect(region.slenderness).toBeCloseTo(8.5, 5);
  });

  test("the upright runs from the cut at y = 15 to the loaded top", async () => {
    const { engine, tessellation } = await splitBracket();
    const loaded = faceWhere(tessellation, (_x, y) => near(y, 100));
    const cut = faceWhere(tessellation, (x, y) => near(y, 15) && x > 90 - 1e-6);
    const region = engine.beam_region(bodyOf(tessellation, loaded));
    expectRecognised(region);
    expect(new Set([region.startFace, region.endFace])).toEqual(
      new Set([loaded, cut]),
    );
    expect(region.length).toBeCloseTo(85, 6);
    expectVector(
      region.startFace === loaded ? region.start : region.end,
      [95, 100, 5],
      6,
    );
  });

  test("the corner region is refused: its fillet curves across the axis", async () => {
    const { engine, tessellation } = await splitBracket();
    const outer = faceWhere(
      tessellation,
      (x, y) => near(x, 100) && y < 15 + 1e-6,
    );
    // The 1 mm fillet in the inner corner, centre (89, 11).
    const fillet = faceWhere(
      tessellation,
      (x, y) =>
        x > 89 - 1e-6 && x < 90 + 1e-6 && y > 10 - 1e-6 && y < 11 + 1e-6,
    );
    const region = engine.beam_region(bodyOf(tessellation, outer));
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("side_curved");
    expect(region.face).toBe(fillet);
    expect(region.message).toMatch(/side face is curved along the length/);
  });
});

describe("regions that are no straight bar", () => {
  test("a tapered bar is refused: the section changes along the length", async () => {
    // 10 mm wide at y = 0, 6 mm at y = 100, 10 mm thick. Faces: 1 y = 0,
    // 2 right flank, 3 y = 100, 4 left flank, 5 z = 0, 6 z = 10.
    const { engine } = await engineWith(
      prismStep(
        [
          [0, 0],
          [10, 0],
          [8, 100],
          [2, 100],
        ],
        10,
        "tapered bar",
      ),
    );
    const region = engine.beam_region(1);
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("section_changes");
    expect(region.endFaces).toEqual([1, 3]);
    expect(region.face).toBe(2);
    expect(region.message).toMatch(/section changes along the length/);
  });

  test("a bent bar is refused: its ends are not parallel", async () => {
    // A 10 × 10 mm bar bent through 90° about z at radius 40 to 50 mm.
    // Faces: 1 z = 0, 2 r = 50, 3 z = 10, 4 r = 40, 5 end θ = 0, 6 end θ = 90°.
    const { engine } = await engineWith(
      revolvedSectorStep(
        [
          [
            meridianLine([50, 0]),
            meridianLine([50, 10]),
            meridianLine([40, 10]),
            meridianLine([40, 0]),
          ],
        ],
        90,
        "bent bar",
      ),
    );
    const region = engine.beam_region(1);
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("ends_not_parallel");
    expect(region.endFaces).toEqual([5, 6]);
    expect(region.message).toMatch(/ends are not parallel/);
  });

  test("a bar with a notch in its side is refused: a side face is curved along the length", async () => {
    // 10 × 10 × 100 mm along y with an R3 half-round notch across the side
    // x = 10 at y = 50. Faces: 1 y = 0, 2 x = 10 below the notch, 3 notch,
    // 4 x = 10 above it, 5 y = 100, 6 x = 0, 7 z = 0, 8 z = 10.
    const { engine } = await engineWith(
      extrudedProfileStep(
        {
          outer: [
            line([10, 0]),
            line([10, 47]),
            arc([10, 53], [10, 50], false),
            line([10, 100]),
            line([0, 100]),
            line([0, 0]),
          ],
          holes: [],
        },
        10,
        "notched bar",
      ),
    );
    const region = engine.beam_region(1);
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("side_curved");
    expect(region.endFaces).toEqual([1, 5]);
    expect(region.face).toBe(3);
    expect(region.message).toMatch(/side face is curved along the length/);
  });

  test("a disc is refused: shorter along its axis than across its section", async () => {
    // Ø50 × 5 mm. Faces: 1 rim, 2 z = 0, 3 z = 5.
    const { engine } = await engineWith(
      extrudedProfileStep(
        { outer: circleLoop([0, 0], 25, true), holes: [] },
        5,
        "disc",
      ),
    );
    const region = engine.beam_region(1);
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("not_slender");
    expect(region.endFaces).toEqual([2, 3]);
    expect(region.face).toBeNull();
    expect(region.message).toMatch(
      /shorter along its axis \(5 mm between face 2 and face 3\) than across its section \(50 mm\)/,
    );
  });

  test("a region whose planar faces all meet is refused: no pair of planar end faces", async () => {
    // A quarter cone: the triangle (r, z) (0, 0), (10, 0), (0, 20) swept 90°
    // about z. Its three planar faces share edges, so no two are ends.
    const { engine } = await engineWith(
      revolvedSectorStep(
        [[meridianLine([10, 0]), meridianLine([0, 20]), meridianLine([0, 0])]],
        90,
        "quarter cone",
      ),
    );
    const region = engine.beam_region(1);
    expect(region.recognised).toBe(false);
    expect(region.reason).toBe("no_end_faces");
    expect(region.endFaces).toEqual([]);
    expect(region.message).toMatch(/no pair of planar end faces/);
  });
});

describe("missing input", () => {
  test("a body that does not exist is an error", async () => {
    const { engine } = await engineWith(
      prismStep(
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
        10,
        "cube",
      ),
    );
    expect(refusalOf(engine, () => engine.beam_region(2))).toMatch(
      /body 2 does not exist: the geometry has body 1/,
    );
    expect(refusalOf(engine, () => engine.beam_region(0))).toMatch(
      /body 0 does not exist/,
    );
  });

  test("without a loaded shape it is an error", async () => {
    const engine = await loadEngine();
    expect(refusalOf(engine, () => engine.beam_region(1))).toMatch(
      /no geometry/i,
    );
  });
});
