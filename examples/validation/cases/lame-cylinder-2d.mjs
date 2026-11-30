// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Thick-walled cylinder under internal pressure in 2D plane strain (KOF-525):
// Lamé's problem, built through the app's 2D path (KOF-522) on a cut plane
// through a long quarter cylinder.
//
//   A long cylinder a ≤ r ≤ b under an internal pressure p, its ends held so
//   it cannot lengthen (plane strain). Lamé's (1852) solution is
//
//     σr = A − B/r²,  σθ = A + B/r²,
//     A = p·a²/(b² − a²),  B = p·a²·b²/(b² − a²),
//
//   so the hoop stress peaks at the bore, σθ(a) = p·(a² + b²)/(b² − a²), and
//   neither stress depends on E or ν (Timoshenko & Goodier, §33).
//
// Built as a user builds it in the GUI (lib/recipe.mjs): import a quarter of
// the cylinder, x, y ≥ 0, 100 mm long, as a STEP file, set the body's Element
// type to 2D (plane strain) on the cut plane z = 50 mm through its middle,
// which prefills the 100 mm depth, mesh the section with quadratic triangles
// (2.5 mm), hold the two cut faces in their normal directions, put the
// pressure on the bore, solve, and read σyy with a probe at the bore on
// y = 0, where it is the hoop stress.
//
// Why this model:
//   - A cut plane through the middle of the long part: the section a plane
//     strain model of a long cylinder stands for, away from the ends. The
//     section is the same at any z; the middle is where the prompt's offset
//     starts.
//   - The symmetry supports are exact for the full ring and remove every
//     rigid-body motion without restraining it anywhere else.
//   - The pressure pushes along the inward normal of the bore face, into the
//     wall: a positive p. In 2D it acts on the section's bore edge.
//   - Quadratic triangles: on y = 0 the hoop stress falls as 1/r² across the
//     wall. Linear triangles read −3.4 % at 2.5 mm.
//
// Read-out: σyy at (a, 0) in the section, as a probe placed there by its
// coordinates reads it: each triangle's stress at its corner there, averaged
// over the triangles that meet at the node. On y = 0 the y direction is the
// hoop direction.
//
// Tolerance: 0.5 %. The read-out approaches σθ(a) from below as h²: −0.86 %
// at 10 mm, −0.22 % at 5 mm and −0.06 % at 2.5 mm (the page's convergence
// study). 0.5 % is eight times the error on this mesh and still fails the
// 10 mm one.
//
// References: Lamé, Leçons sur la théorie mathématique de l'élasticité des
// corps solides (1852); Timoshenko & Goodier, Theory of Elasticity, §33.

import { arc, extrudedProfileStep, line } from "../../gallery/step-prism.mjs";
import { APP_STEEL } from "../lib/recipe.mjs";

const E = APP_STEEL.young; // MPa
const nu = APP_STEEL.poisson;
const a = 50, // bore radius (mm)
  b = 100, // outer radius (mm)
  depth = 100; // length of the modelled cylinder (mm)
const p = 10; // internal pressure (MPa)
const h = 2.5; // Netgen maximum element size (mm)

/** Lamé's hoop stress at radius r (MPa). */
export const hoopStress = (r) =>
  ((p * a * a) / (b * b - a * a)) * (1 + (b * b) / (r * r));

const mid = depth / 2;
const symX = { at: [0, (a + b) / 2, mid / 2] }; // x = 0 cut, y ∈ [a, b]
const symY = { at: [(a + b) / 2, 0, mid / 2] }; // y = 0 cut, x ∈ [a, b]
const bore = { at: [a * Math.SQRT1_2, a * Math.SQRT1_2, mid / 2] };

export default {
  id: "lame-cylinder-2d",
  name: "Thick-walled cylinder in 2D",
  quantity: "hoop stress σθ at the bore",
  unit: "MPa",
  tolPct: 0.5,
  figure: {
    field: "vonMises",
    view: [0, 0, -1],
    deform: false,
  },
  page: {
    summary:
      "Lamé's thick-walled cylinder under internal pressure, solved as a 2D plane-strain section cut through the middle of a long cylinder.",
    model:
      "A quarter of the cylinder, as a 2D plane-strain section on the cut plane z = 50 mm, quadratic triangles.",
    inputs: [
      ["a", a, "mm"],
      ["b", b, "mm"],
      ["L", depth, "mm"],
      ["E", E, "MPa"],
      ["ν", nu, ""],
      ["p", p, "MPa"],
    ],
    supports: "Symmetry: Ux on the x = 0 edge, Uy on the y = 0 edge.",
    loads: "Internal pressure p on the bore.",
    measured: "σyy at the bore on y = 0, (a, 0), read with a probe.",
    source: "Lamé (1852); Timoshenko & Goodier",
  },
  recipe: {
    step: () =>
      extrudedProfileStep(
        {
          outer: [
            line([b, 0]),
            arc([0, b], [0, 0], true),
            line([0, a]),
            arc([a, 0], [0, 0], false),
          ],
          holes: [],
        },
        depth,
        "Thick-walled cylinder (quarter)",
      ),
    splits: [],
    discretization: {
      kind: "planeStrain",
      basis: { kind: "plane", normal: [0, 0, 1], offset: mid },
      thickness: depth,
    },
    mesh: { maxElementSize: h, order: 2 },
    material: APP_STEEL,
    supports: [
      { name: "Symmetry x = 0", faces: [symX], dofs: [0], value: 0 },
      { name: "Symmetry y = 0", faces: [symY], dofs: [1], value: 0 },
    ],
    loads: [
      { name: "Internal pressure", kind: "pressure", faces: [bore], value: p },
    ],
    readout: {
      quantity: "Hoop stress at the bore",
      probe: {
        kind: "stress",
        field: "Normal stress σyy",
        at: [a, 0, mid],
        unit: "MPa",
      },
      formula: "Lamé: p·(a² + b²)/(b² − a²)",
      reference: hoopStress(a),
    },
  },
};
