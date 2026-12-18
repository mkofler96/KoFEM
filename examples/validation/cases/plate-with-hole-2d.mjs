// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Plate with a central circular hole in 2D plane stress (KOF-525): the
// Kirsch stress-concentration problem in the strip of plate-with-hole.mjs,
// built through the app's 2D path (KOF-522) instead of as a thin solid.
//
//   A long thin strip of width W = 2b with a central hole of radius a,
//   pulled by a uniform tension σ at its ends. At the hole edge across the
//   load the stress peaks at σ_max = Kt·σ. In an infinite plate Kt = 3
//   (Kirsch); in a strip with 2a/W = 0.2, as here, Kt = 3.14 on the gross
//   stress σ (Howland 1930; Heywood's fit in Peterson's, chart 4.1, gives
//   3.14 too).
//
// Built as a user builds it in the GUI (lib/recipe.mjs): import the quarter
// x, y ≥ 0 of the strip as a STEP file, set the body's Element type to 2D
// (plane stress) on its top face, which prefills the 1 mm thickness, give
// the hole face a 0.5 mm element size, mesh it with quadratic triangles
// (4 mm), hold the two cut faces in their normal directions, pull the x = L
// face, solve, and read σxx with a probe at the top of the hole, divided
// by σ.
//
// Why this model:
//   - The face basis is the strip's top face: the section is the quarter
//     strip, and the thickness the prompt measures is the plate's. Plane
//     stress assumes exactly what the thin plate does (σzz = 0), and with
//     only tractions on its boundary the in-plane stress depends on neither
//     E, ν nor the thickness (Michell).
//   - The symmetry supports and the strip length (L = 3b) are the 3D case's:
//     exact for the full strip, and long enough that the end tension has
//     become Howland's strip field before it reaches the hole.
//   - The pull is a pressure of −σ on the end face (the app's pressure pushes
//     along the inward normal): in 2D it acts on the section's end edge as
//     the traction σ, whatever the thickness.
//   - Quadratic triangles with the hole edge refined to 0.5 mm: the peak sits
//     on the hole edge and falls off over about a radius. Uniform meshes read
//     −2.0 % at 2 mm and −0.3 % at 1 mm (17 000 triangles); the local size on
//     the hole gets closer from about 1 300 triangles.
//
// Read-out: σxx at (0, a) on the top face, as a probe placed there by its
// coordinates reads it: each triangle's stress at its corner there, averaged
// over the triangles that meet at the node.
//
// Tolerance: 1 %. On meshes refined at the hole the read-out settles about
// 0.2 % above 3.14 (hole sizes 1 and 0.5 mm: +0.18 % and +0.17 %; uniform
// 0.5 mm: +0.20 %): it converges to about 3.146. Howland's 3.14 carries three significant
// figures (±0.16 %), and the finite strip is not his infinitely long one.
// 1 % covers both with margin and still fails a mesh that does not resolve
// the hole: a 2 mm hole size reads −3.9 %.
//
// References: Kirsch (1898); Howland, Phil. Trans. R. Soc. A 229 (1930)
// 49–86; Pilkey & Pilkey, Peterson's Stress Concentration Factors, chart 4.1.

import { quarterStripWithHoleStep } from "../../gallery/step-prism.mjs";
import { APP_STEEL } from "../lib/recipe.mjs";

const E = APP_STEEL.young; // MPa
const nu = APP_STEEL.poisson;
const a = 10, // hole radius (mm)
  b = 50, // strip half-width (mm): W = 2b, 2a/W = 0.2
  L = 150, // strip half-length (mm), three half-widths
  t = 1; // plate thickness (mm)
const sigma = 100; // gross tension at the ends (MPa)
const h = 4; // Netgen maximum element size (mm)
const holeSize = 0.5; // element size on the hole edge (mm)

// Howland's Kt on the gross stress for 2a/W = 0.2.
const KT_HOWLAND = 3.14;

// A point inside each face: what a user clicks to pick it.
const top = { at: [L / 2, b / 2, t] }; // z = t, the basis face
const symX = { at: [0, (a + b) / 2, t / 2] }; // x = 0 cut, y ∈ [a, b]
const symY = { at: [(a + L) / 2, 0, t / 2] }; // y = 0 cut, x ∈ [a, L]
const end = { at: [L, b / 2, t / 2] }; // x = L, the loaded end
const hole = { at: [a * Math.SQRT1_2, a * Math.SQRT1_2, t / 2] };

export default {
  id: "plate-with-hole-2d",
  name: "Plate with a hole in 2D",
  quantity: "stress-concentration factor Kt",
  unit: "",
  tolPct: 1,
  // The stress around the hole, seen face-on.
  figure: {
    field: "vonMises",
    view: [0, 0, -1],
    deform: false,
    focus: {
      center: [2.2 * a, 1.32 * a, t],
      half: 2.2 * a,
      aspect: 0.6,
    },
  },
  page: {
    summary:
      "Kirsch's stress concentration at a hole in a strip, solved as a 2D plane-stress model on the plate's face.",
    model:
      "The quarter x, y ≥ 0 of a long strip with a central hole, as a 2D plane-stress section on its top face, quadratic triangles refined at the hole.",
    inputs: [
      ["a", a, "mm"],
      ["b", b, "mm"],
      ["L", L, "mm"],
      ["t", t, "mm"],
      ["E", E, "MPa"],
      ["ν", nu, ""],
      ["σ", sigma, "MPa"],
    ],
    supports: "Symmetry: Ux on the x = 0 edge, Uy on the y = 0 edge.",
    loads: "σ as an outward pressure on the x = L edge.",
    measured:
      "σxx at the top of the hole, (0, a), read with a probe, divided by σ.",
    source: "Kirsch (1898); Howland (1930); Peterson's",
  },
  recipe: {
    step: () =>
      quarterStripWithHoleStep(a, b, L, t, "Plate with a hole (quarter)"),
    splits: [],
    discretization: {
      kind: "planeStress",
      basis: { kind: "face", at: top.at },
      thickness: t,
    },
    mesh: {
      maxElementSize: h,
      order: 2,
      localSizes: [{ faces: [hole], size: holeSize }],
    },
    material: APP_STEEL,
    supports: [
      { name: "Symmetry x = 0", faces: [symX], dofs: [0], value: 0 },
      { name: "Symmetry y = 0", faces: [symY], dofs: [1], value: 0 },
    ],
    loads: [{ name: "Tension", kind: "pressure", faces: [end], value: -sigma }],
    readout: {
      quantityKey: "stressConcentrationRatio",
      probe: {
        kind: "stress",
        field: "Normal stress σxx",
        at: [0, a, t],
        divideBy: sigma,
        unit: "",
      },
      formula: "Howland's Kt for 2a/W = 0.2",
      reference: KT_HOWLAND,
    },
  },
};
