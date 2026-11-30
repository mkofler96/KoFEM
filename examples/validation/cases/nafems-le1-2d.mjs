// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// NAFEMS LE1 — elliptic membrane (The Standard NAFEMS Benchmarks, TNSB
// Rev. 3, 1990) as a 2D plane-stress model (KOF-525): the benchmark of
// nafems-le1.mjs, built through the app's 2D path (KOF-522) instead of as a
// thin solid.
//
//   A quarter of an elliptic ring, x, y ≥ 0, between the inner ellipse
//   (x/2000)² + (y/1000)² = 1 and the outer ellipse (x/3250)² + (y/2750)² = 1
//   (mm), 100 mm thick, in plane stress. Steel, E = 210 GPa, ν = 0.3. The
//   outer edge BC carries a uniform outward pressure of 10 MPa; the edge AB
//   (x = 0) is held in x and the edge CD (y = 0) in y. NAFEMS gives the
//   tangential stress σyy = 92.7 MPa at D = (2000, 0), where the inner
//   ellipse is sharpest.
//
// Built as a user builds it in the GUI (lib/recipe.mjs): import the quarter
// ring, 100 mm thick, as a STEP file, set the body's Element type to 2D
// (plane stress) on its top face, which prefills the 100 mm thickness, give
// the inner elliptic face a 12.5 mm element size, mesh it with quadratic
// triangles (50 mm), hold the two cut faces, pull the outer face, solve, and
// read σyy with a probe at D.
//
// Why this model:
//   - Plane stress is the benchmark's own idealisation: as a 2D model there
//     is no thickness to mesh and no 3D effect at D, which the solid case
//     carries.
//   - The outward pressure is −10 MPa in the app, whose pressure pushes along
//     the inward normal.
//   - Quadratic triangles, refined along the inner ellipse: the peak at D
//     sits on the sharpest part of the inner edge. Uniform quadratic meshes
//     approach the target from below, −0.6 % at 50 mm and −0.19 % at 25 mm
//     (19 000 triangles); with 12.5 mm on the inner edge the 50 mm mesh reads
//     the converged value from about 6 400 triangles. NAFEMS' own coarse
//     meshes of linear triangles read up to 45 % low.
//
// Read-out: σyy at D on the top face, as a probe placed there by its
// coordinates reads it: each triangle's stress at its corner D, averaged
// over the triangles that meet there.
//
// Tolerance: 0.5 %. The refined meshes all read 0.01–0.05 % below 92.7
// (inner edge 50, 25 and 12.5 mm on a 100 mm or 50 mm mesh): about 92.68,
// within the three significant figures NAFEMS gives. 0.5 % leaves room for a
// different mesher build and still fails a mesh that does not resolve the
// peak: the uniform 100 mm quadratic mesh reads −2.1 %.

import { ellipticMembraneStep } from "../../gallery/step-prism.mjs";
import { APP_STEEL } from "../lib/recipe.mjs";

const E = APP_STEEL.young; // MPa
const nu = APP_STEEL.poisson;
const t = 100; // thickness (mm)
const p = 10; // outward pressure on the outer edge (MPa)
const h = 50; // Netgen maximum element size (mm)
const innerSize = 12.5; // element size along the inner ellipse (mm)

const D = [2000, 0, t];

export default {
  id: "nafems-le1-2d",
  name: "NAFEMS LE1 in 2D: elliptic membrane",
  quantity: "tangential stress σyy at D",
  unit: "MPa",
  tolPct: 0.5,
  figure: {
    field: "vonMises",
    view: [0, 0, -1],
    deform: false,
  },
  page: {
    summary:
      "The NAFEMS elliptic membrane as a 2D plane-stress model: σyy = 92.7 MPa at the sharp end of the inner ellipse, from quadratic triangles.",
    model:
      "Quarter of the elliptic ring as a 2D plane-stress section on its top face, quadratic triangles refined along the inner ellipse.",
    inputs: [
      ["t", t, "mm"],
      ["E", E, "MPa"],
      ["ν", nu, ""],
      ["p", p, "MPa"],
    ],
    supports: "Ux on the edge x = 0, Uy on the edge y = 0.",
    loads: "10 MPa outward pressure on the outer elliptic edge.",
    measured: "σyy at D = (2000, 0) mm, read with a probe.",
    source: "NAFEMS TNSB Rev. 3 (1990), test LE1",
  },
  recipe: {
    step: () => ellipticMembraneStep(t, "NAFEMS LE1 elliptic membrane"),
    splits: [],
    discretization: {
      kind: "planeStress",
      basis: { kind: "face", at: [2600, 600, t] },
      thickness: t,
    },
    mesh: {
      maxElementSize: h,
      order: 2,
      localSizes: [
        {
          // A point on the inner ellipse at 0.3 rad of its parameter.
          faces: [{ at: [2000 * Math.cos(0.3), 1000 * Math.sin(0.3), t / 2] }],
          size: innerSize,
        },
      ],
    },
    material: APP_STEEL,
    supports: [
      {
        name: "Symmetry x = 0",
        faces: [{ at: [0, 1800, t / 2] }],
        dofs: [0],
        value: 0,
      },
      {
        name: "Symmetry y = 0",
        faces: [{ at: [2600, 0, t / 2] }],
        dofs: [1],
        value: 0,
      },
    ],
    loads: [
      {
        name: "Outward pressure",
        kind: "pressure",
        // A point on the outer ellipse at 45° of its parameter.
        faces: [{ at: [3250 * Math.SQRT1_2, 2750 * Math.SQRT1_2, t / 2] }],
        value: -p,
      },
    ],
    readout: {
      quantity: "Tangential stress at D",
      probe: { kind: "stress", field: "Normal stress σyy", at: D, unit: "MPa" },
      formula: "NAFEMS LE1 target",
      reference: 92.7,
    },
  },
};
