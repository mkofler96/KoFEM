// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bimetallic strip — two bonded layers of steel and brass, clamped at one end
// and heated uniformly (KOF-544).
//
//   Strip of length L along x, width b along z, a steel layer (y from 0 to t)
//   under a brass layer (y from t to 2t), bonded over the whole length,
//   clamped over the end face x = 0 of both layers and heated by ΔT. The
//   reference is Timoshenko's bi-metal curvature, δ = −κ·L²/2 at the free end.
//   The derivation and why the tolerance is 2 % are on the page
//   (../textbook/bimetallic-strip.mjs).
//
// Built as a user builds it in the GUI (lib/recipe.mjs): import the 100 × 2 × 2
// mm block, split it into two bodies at y = t (the pieces stay regions of one
// body, bonded at the cut and meshed conforming across it), give the block
// steel and the upper region brass, clamp both end faces at x = 0, add the
// temperature change, solve, and read the mean y-displacement of both end
// faces at x = L in the Results panel's hand check.
//
// Materials (each cited on the page):
//   - Steel: structural steel S235 as the app's default material defines it,
//     the EN 1993-1-1 §3.2.6 design values E = 210 GPa, ν = 0.3,
//     α = 12 × 10⁻⁶ /°C, restated openly by the Steel Construction Institute
//     (https://www.steelconstruction.info/Steel_material_properties);
//   - Brass: cartridge brass C26000 (70Cu-30Zn), Copper Development
//     Association, https://alloys.copper.org/alloy/C26000: modulus of
//     elasticity in tension 16 000 ksi (110.3 GPa), modulus of rigidity
//     6 000 ksi (ν = E/(2G) − 1 = 0.33), coefficient of thermal expansion
//     11.1 × 10⁻⁶ /°F over 68–572 °F (20–300 °C), which is 19.98 × 10⁻⁶ /°C,
//     specific gravity 8.53.
//   Each value is the number a user types into the material form, at the
//   datasheet's precision: the hand check compares the model's materials with
//   these to 1 part in 10⁹, so a value typed from the page must equal it.
//
// Reference: S. Timoshenko, "Analysis of bi-metal thermostats", J. Opt. Soc.
// Am. 11 (1925) 233–255 (subscription only); the same curvature in open form,
// DoITPoMS, University of Cambridge, "Thermal expansion and the bi-material
// strip", eq. (4) and, for equal thicknesses, eq. (6):
// https://www.doitpoms.ac.uk/tlplib/thermal-expansion/printall.php

import { prismStep } from "../../gallery/step-prism.mjs";

export const STEEL = Object.freeze({
  name: "Steel S235",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  expansion: 12e-6,
});

export const BRASS = Object.freeze({
  name: "Brass C26000",
  young: 110300,
  poisson: 0.33,
  density: 8.53e-9,
  expansion: 19.98e-6,
});

const L = 100; // mm, along x
const t = 1; // mm, each layer, along y
const b = 2; // mm, width along z
const dT = 100; // °C

/** Timoshenko's curvature of two layers of thickness t1 (E1, α1) and t2 (E2, α2). */
export function bimetalCurvature({ t1, t2, E1, E2, alpha1, alpha2, dT }) {
  const m = t1 / t2,
    n = E1 / E2,
    h = t1 + t2;
  return (
    (6 * (alpha2 - alpha1) * dT * (1 + m) ** 2) /
    (h * (3 * (1 + m) ** 2 + (1 + m * n) * (m * m + 1 / (m * n))))
  );
}

const kappa = bimetalCurvature({
  t1: t,
  t2: t,
  E1: STEEL.young,
  E2: BRASS.young,
  alpha1: STEEL.expansion,
  alpha2: BRASS.expansion,
  dT,
});

// A point in the middle of each face a user clicks.
const steelEnd = (x) => ({ at: [x, t / 2, b / 2] });
const brassEnd = (x) => ({ at: [x, t + t / 2, b / 2] });
const brassLayer = { at: [L / 2, 2 * t, b / 2] };

// The page lists α in units of 10⁻⁶ /°C, as datasheets give it.
export const MICRO = 1e-6;
const inputs = [
  ["L", L, "mm"],
  ["t", t, "mm"],
  ["b", b, "mm"],
  ["ΔT", dT, "°C"],
  ["E₁", STEEL.young, "MPa"],
  ["ν₁", STEEL.poisson, ""],
  ["α₁", STEEL.expansion / MICRO, "× 10⁻⁶ /°C"],
  ["E₂", BRASS.young, "MPa"],
  ["ν₂", BRASS.poisson, ""],
  ["α₂", BRASS.expansion / MICRO, "× 10⁻⁶ /°C"],
];

export default {
  id: "bimetallic-strip",
  name: "Bimetallic strip under a temperature change",
  quantity: "tip deflection δ",
  unit: "mm",
  tolPct: 2,
  readout: { field: "Uy", stat: "Min" },
  page: {
    summary:
      "Steel bonded to brass and heated: two materials in one body, bent by their different thermal expansion.",
    model:
      "Strip of span L along x: a steel layer under a brass layer, each t thick and b wide, bonded over the whole length.",
    inputs,
    supports: "Both end faces at x = 0 fixed (Ux, Uy, Uz).",
    loads: "A uniform temperature change ΔT over the whole strip; no force.",
    measured: "Mean y-displacement of both end faces at x = L.",
    source: "Timoshenko (1925), bi-metal thermostats",
  },
  recipe: {
    step: () =>
      prismStep(
        [
          [0, 0],
          [L, 0],
          [L, 2 * t],
          [0, 2 * t],
        ],
        b,
        "Bimetallic strip",
      ),
    splits: [{ mode: "bodies", origin: [0, t, 0], normal: [0, 1, 0] }],
    discretization: { kind: "solid" },
    mesh: { maxElementSize: 0.5, order: 2 },
    material: STEEL,
    regionMaterials: [{ region: brassLayer, material: BRASS }],
    supports: [
      {
        name: "Clamped end",
        faces: [steelEnd(0), brassEnd(0)],
        dofs: [0, 1, 2],
        value: 0,
      },
    ],
    loads: [],
    temperature: { formula: String(dT) },
    readout: {
      quantityKey: "tipDeflection",
      probe: {
        kind: "displacement",
        component: 1,
        faces: [steelEnd(L), brassEnd(L)],
        unit: "mm",
      },
      formula: "−κ·L² / 2",
      reference: (-kappa * L ** 2) / 2,
    },
  },
};
