// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plate-with-hole symmetry example (KOF-427): the strip of the plate with
// a hole (examples/validation/cases/plate-with-hole.mjs), here at its full
// thickness, solved whole and as a quarter, under a centred pull and under an
// off-centre one. generate-plate-with-hole-symmetry.mjs builds all four from
// these recipes (lib/pipeline.mjs); the example opens the quarter under the
// centred pull, and web/tests/examples-by-hand.spec.ts walks that one with
// real clicks.
//
// The quarter x, y ≥ 0 (quarterStripWithHoleStep): Ux = 0 on the cut x = 0,
// Uy = 0 on the cut y = 0, and Uz = 0 on the bottom face, which neither cut
// holds. The whole strip (stripWithHoleStep) carries the same bottom support,
// and pads 1 mm wide hold it in the plane where the symmetric solution does
// not move anyway: Ux on the long edges across x = 0, Uy at the middle of
// each end. Both models solve the same problem; the pads only take the
// rigid-body motion out of the whole strip.
//
// The centred pull is a uniform tension σ on both ends. The quarter carries
// its share, σ·b·t on its one end. The off-centre pull puts the same total
// force on each end's upper half only, so the traction there is 2σ: a
// symmetric part about y = 0 plus an antisymmetric one, in-plane bending,
// that a quarter cannot hold. The quarter carries the traction its end face
// sees, 2σ·b·t; its mirror image adds the same on the lower half, which is
// not there.

import { quarterStripWithHoleStep, stripWithHoleStep } from "../step-prism.mjs";
import { APP_STEEL } from "../../validation/lib/recipe.mjs";

export const A = 10; // hole radius (mm)
export const B = 50; // strip half-width (mm): 2a/W = 0.2
export const L = 150; // strip half-length (mm), three half-widths
export const T = 1; // plate thickness (mm), a/10: plane stress
export const PAD = 1; // width of the whole strip's support pads (mm)
export const SIGMA = 100; // gross tension at the ends (MPa)
// Howland's Kt on the gross stress for 2a/W = 0.2 (plate-with-hole.mjs).
export const KT_HOWLAND = 3.14;

const z = T / 2;
const mesh = { maxElementSize: 2, order: 2 };
const bottom = { at: [L / 2, B / 2, 0] };

// The quarter's faces, by a point on each.
const quarter = {
  cutX: { at: [0, (A + B) / 2, z] },
  cutY: { at: [(A + L) / 2, 0, z] },
  end: { at: [L, B / 2, z] },
  hole: { at: [A * Math.SQRT1_2, A * Math.SQRT1_2, z] },
};

// The whole strip's faces. An end is four faces: lower, two pads, upper.
const endFaces = (x) => [
  { at: [x, -(B + PAD) / 2, z] },
  { at: [x, -PAD / 2, z] },
  { at: [x, PAD / 2, z] },
  { at: [x, (B + PAD) / 2, z] },
];
const upperHalf = (x) => endFaces(x).slice(2);
const full = {
  padsX: [{ at: [0, -B, z] }, { at: [0, B, z] }],
  padsY: [L, -L].flatMap((x) => endFaces(x).slice(1, 3)),
  hole: [
    [1, -1],
    [-1, -1],
    [-1, 1],
    [1, 1],
  ].map(([sx, sy]) => ({
    at: [sx * A * Math.SQRT1_2, sy * A * Math.SQRT1_2, z],
  })),
};

const peakOnHole = (faces) => ({
  quantityKey: "stressConcentrationRatio",
  probe: {
    kind: "stress",
    field: "vonMises",
    stat: "max",
    faces,
    divideBy: SIGMA,
    unit: "",
  },
  formula: "Howland's Kt for 2a/W = 0.2",
  reference: KT_HOWLAND,
});

const pull = (name, faces, force) => ({
  name,
  kind: "force",
  faces,
  components: [force, 0, 0],
});

const quarterRecipe = (endForce) => ({
  step: () =>
    quarterStripWithHoleStep(A, B, L, T, "Plate with a hole (one quarter)"),
  splits: [],
  discretization: { kind: "solid" },
  mesh,
  material: APP_STEEL,
  supports: [
    { name: "Symmetry x = 0", faces: [quarter.cutX], dofs: [0], value: 0 },
    { name: "Symmetry y = 0", faces: [quarter.cutY], dofs: [1], value: 0 },
    { name: "Bottom", faces: [bottom], dofs: [2], value: 0 },
  ],
  loads: [pull("Tension", [quarter.end], endForce)],
  readout: peakOnHole([quarter.hole]),
});

const fullRecipe = (loadFaces) => ({
  step: () => stripWithHoleStep(A, B, L, PAD, T, "Plate with a hole"),
  splits: [],
  discretization: { kind: "solid" },
  mesh,
  material: APP_STEEL,
  supports: [
    { name: "Pads x = 0", faces: full.padsX, dofs: [0], value: 0 },
    { name: "Pads y = 0", faces: full.padsY, dofs: [1], value: 0 },
    { name: "Bottom", faces: [bottom], dofs: [2], value: 0 },
  ],
  loads: [
    pull("Tension x = L", loadFaces(L), 2 * SIGMA * B * T),
    pull("Tension x = −L", loadFaces(-L), -2 * SIGMA * B * T),
  ],
  readout: peakOnHole(full.hole),
});

/** The four models the page compares, by id. */
export const MODELS = {
  full: fullRecipe(endFaces),
  quarter: quarterRecipe(SIGMA * B * T),
  "full-off-centre": fullRecipe(upperHalf),
  "quarter-off-centre": quarterRecipe(2 * SIGMA * B * T),
};

/** The hole faces of each model: the upper half y > 0 and the lower half. */
export const HOLE_HALVES = {
  full: { upper: full.hole.slice(2), lower: full.hole.slice(0, 2) },
  quarter: { upper: [quarter.hole], lower: [] },
};

export default MODELS.quarter;
