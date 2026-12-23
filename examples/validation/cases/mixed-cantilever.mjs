// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A cantilever strip whose clamped half is a solid and whose free half is a
// shell (KOF-396): the joint between a shell's edge and a solid's face, on its
// own, where the answer is known.
//
//   Strip of span L along x, width b along z, thickness t along y, clamped
//   at x = 0, tip load P (−y) on the free end. The two halves are separate
//   bodies that meet at x = L/2; the free one is marked Shell, so the app
//   meshes it to its mid-surface (y = t/2) and joins that edge to the solid's
//   face at x = L/2 (the coupled path, lib/solve/coupledRust.ts). The joint
//   has to carry the shear force P and the bending moment P·L/2. By
//   Euler–Bernoulli theory the tip deflects by
//
//     δ = −P·L³ / (3·E·I),   I = b·t³/12,
//
//   the same whichever element type each half has. A joint that let the
//   shell rotate as a hinge would make the strip a mechanism; one that held
//   it too stiffly, or too loosely, moves the tip.
//
// Built as a user builds it in the GUI (lib/recipe.mjs): import the two halves
// as one STEP file, set the free half's element type to Shell, mesh at 1 mm
// (linear elements: a shell facet, and a tetrahedron joined to one, is linear),
// clamp the x = 0 face, load the free end (an Edge pick: the face collapsed to
// the shell's rim), solve, and read the y-displacement of the tip corner.
//
// Tolerance: 5 %. The solid half carries 7/8 of the tip deflection
// (∫ M·m over 0 … L/2 against 0 … L), and on linear tetrahedra it locks in
// bending: about 3 % too stiff at 1 mm, ten elements through t. The
// convergence study on the page solves this recipe on four meshes and shows
// the error falling as the solid is refined; the shell half is converged on
// all of them. The cantilever-beam case shows the same locking on an
// all-solid beam.
//
// Reference: Euler–Bernoulli beam theory (Gere & Goodno, deflections of beams).

import { extrudedProfilesStep, line } from "../../gallery/step-prism.mjs";
import { APP_STEEL } from "../lib/recipe.mjs";

const E = APP_STEEL.young; // MPa
const nu = APP_STEEL.poisson;
const L = 200, // mm, span along x
  t = 10, // mm, thickness along y (the load direction)
  b = 20; // mm, width along z (the extrusion)
const P = 100; // tip load (N), downward

const I = (b * t ** 3) / 12;
const half = L / 2;

const block = (x0, x1) => ({
  outer: [line([x1, 0]), line([x1, t]), line([x0, t]), line([x0, 0])],
  holes: [],
});

// Points in the middle of faces: what a user clicks.
const face = {
  clamped: { at: [0, t / 2, b / 2] },
  loaded: { at: [L, t / 2, b / 2] },
  solidTop: { at: [half / 2, t, b / 2] },
  shellTop: { at: [half + half / 2, t, b / 2] },
};
// The corner of the free end on the shell's mid-surface: a node of every mesh.
const tipCorner = [L, t / 2, 0];

export default {
  id: "mixed-cantilever",
  name: "Cantilever, half solid and half shell",
  quantity: "tip deflection δ",
  unit: "mm",
  tolPct: 5,
  readout: { field: "Uy", stat: "Min" },
  page: {
    summary:
      "A shell joined to a solid, carrying shear and bending across the joint, against Euler–Bernoulli theory.",
    model:
      "Strip of span L along x, width b, thickness t, in two bodies meeting at mid-span: the clamped half Solid, the free half Shell; I = b·t³/12.",
    inputs: [
      ["L", L, "mm"],
      ["b × t", `${b} × ${t}`, "mm"],
      ["E", E, "MPa"],
      ["ν", nu, ""],
      ["P", P, "N"],
    ],
    supports: "x = 0 face of the solid fixed (Ux, Uy, Uz).",
    loads: "P in −y as a force on the free end, the shell's edge.",
    measured: "y-displacement of the free end's corner on the mid-surface.",
    source: "Euler–Bernoulli beam theory",
  },
  recipe: {
    step: () =>
      extrudedProfilesStep(
        [block(0, half), block(half, L)],
        b,
        "Half-solid, half-shell cantilever",
      ),
    splits: [],
    discretization: {
      kind: "mixed",
      bodies: [
        { body: face.solidTop, kind: "solid" },
        { body: face.shellTop, kind: "shell", thickness: t },
      ],
    },
    mesh: { maxElementSize: 1, order: 1 },
    material: APP_STEEL,
    supports: [
      { name: "Clamp", faces: [face.clamped], dofs: [0, 1, 2], value: 0 },
    ],
    loads: [
      {
        name: "Tip load",
        kind: "force",
        faces: [face.loaded],
        components: [0, -P, 0],
      },
    ],
    readout: {
      quantityKey: "tipDeflection",
      probe: { kind: "displacement", component: 1, at: tipCorner, unit: "mm" },
      formula: "−P·L³ / (3·E·I)",
      reference: -(P * L ** 3) / (3 * E * I),
    },
  },
};
