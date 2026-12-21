// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The MBB beam's recipe (KOF-322): how a user builds the topology-optimization
// example in the GUI from one STEP file. generate-mbb-topopt.mjs builds the
// example from it (lib/pipeline.mjs), and web/tests/examples-by-hand.spec.ts
// walks it with real clicks.
//
//   1. Import mbb-beam-topopt.step: a plain 300 × 50 × 10 mm block, six faces.
//   2. Split faces with planes x = c, so that the supports and the load sit on
//      their own CAD faces: the bottom face at x = 5, then its long piece at
//      x = 295 (the pin and roller pads); the top face at x = 145, then its
//      right piece at x = 155 (the 10 mm load pad). Each split's face is named
//      by a point on the piece it cuts, after the splits before it.
//   3. Mesh with a 2.5 mm max element size, linear tetrahedra.
//   4. Supports: the left pad Ux Uy Uz, the right pad Uy only (a roller).
//      Load: Fy = −1000 N on the mid-span pad.
//   5. Optimize: minimum compliance, volume fraction 0.5, p = 3, r_min = 10 mm,
//      move limit 0.2, at most 300 iterations, tolerance 0.01, crisp design,
//      loads and supports kept solid.
//
// The read-out is the final compliance the Results panel shows after the run.
// It has no closed form; the page publishes the app's own converged value.

import { prismStep } from "../step-prism.mjs";
import { APP_STEEL } from "../../validation/lib/recipe.mjs";

export const L = 300; // span (mm)
export const H = 50; // height (mm)
export const T = 10; // thickness (mm)
export const PAD = 5; // width of each support pad (mm)
export const LOAD_PAD = 10; // width of the load pad at mid-span (mm)
export const F = 1000; // central load (N), downward

// Mid-thickness points on each face a step names.
const z = T / 2;
const bottom = (x) => ({ at: [x, 0, z] });
const top = (x) => ({ at: [x, H, z] });
const pinPad = bottom(PAD / 2);
const rollerPad = bottom(L - PAD / 2);
const loadPad = top(L / 2);
const cutAtX = (face, x) => ({
  mode: "faces",
  faces: [face],
  origin: [x, 0, 0],
  normal: [1, 0, 0],
});

export default {
  step: () =>
    prismStep(
      [
        [0, 0],
        [L, 0],
        [L, H],
        [0, H],
      ],
      T,
      "MBB beam",
    ),
  splits: [
    cutAtX(bottom(L / 2), PAD), // the whole bottom face
    cutAtX(bottom(L / 2), L - PAD), // its piece x ∈ [5, 300]
    cutAtX(top(L / 3), L / 2 - LOAD_PAD / 2), // the whole top face
    cutAtX(top((2 * L) / 3), L / 2 + LOAD_PAD / 2), // its piece x ∈ [145, 300]
  ],
  discretization: { kind: "solid" },
  // Four element sizes through the thickness, ~71k elements (KOF-315). The
  // 10 mm filter radius, not the mesh, sets the member width; the finer mesh
  // lets the smooth boundary follow the members.
  mesh: { maxElementSize: 2.5, order: 1 },
  material: APP_STEEL,
  supports: [
    { name: "Pin", faces: [pinPad], dofs: [0, 1, 2], value: 0 },
    { name: "Roller", faces: [rollerPad], dofs: [1], value: 0 },
  ],
  loads: [
    {
      name: "Central load",
      kind: "force",
      faces: [loadPad],
      components: [0, -F, 0],
    },
  ],
  optimize: {
    objective: "min_compliance",
    volumeFraction: 0.5,
    penalty: 3,
    // Two element sizes, for a truss with distinct members.
    filterRadius: 10,
    moveLimit: 0.2,
    // With the crisp design (KOF-249) the run ends once the design settles
    // at the sharpest projection: at iteration 138 on this mesh, after the
    // largest density change jumps each time the projection sharpens. The
    // unprojected run met the tolerance only between bursts of the nearly
    // void elements (KOF-360). The cap leaves room for twice the iterations.
    maxIterations: 300,
    tolerance: 0.01,
    projection: true,
    keepLoadsAndSupportsSolid: true,
  },
  readout: {
    quantity: "Final compliance",
    probe: { kind: "compliance", unit: "N·mm" },
  },
};
