// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plate-with-hole symmetry example (KOF-427): the strip solved whole and
// as a quarter, under a centred and an off-centre pull. Under the off-centre
// pull the quarter carries 2σ, the traction its end face sees.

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

const fullHole = { upper: full.hole.slice(2), lower: full.hole.slice(0, 2) };
// The quarter has no lower half: its mirror image stands for it.
const quarterHole = { upper: [quarter.hole], lower: "mirror" };

/** The four models the page compares, by id, with their hole's two halves. */
export const MODELS = {
  full: { recipe: fullRecipe(endFaces), hole: fullHole },
  quarter: { recipe: quarterRecipe(SIGMA * B * T), hole: quarterHole },
  "full-off-centre": { recipe: fullRecipe(upperHalf), hole: fullHole },
  "quarter-off-centre": {
    recipe: quarterRecipe(2 * SIGMA * B * T),
    hole: quarterHole,
  },
};

export default MODELS.quarter.recipe;
