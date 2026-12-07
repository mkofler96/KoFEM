// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A cantilever modelled as a beam (KOF-553), for the validation cases
// cases/beam-cantilever-rectangle.mjs and cases/beam-cantilever-i-section.mjs.
//
//   A prism of the section (a polygon in the xy plane, symmetric about its
//   centroid in y), extruded along z and split at z = L into the beam region
//   (0 ≤ z ≤ L) and a short end cap (L ≤ z ≤ L + c). The beam region is set
//   to Beam: the app puts two-node Timoshenko elements on its centroidal axis
//   and joins its end at z = L to the cap's face with a distributing
//   coupling. The cap stays Solid, since the app solves beams joined to
//   solids; the load P (−y) acts on the cap's free face. The beam's end face
//   z = 0 is clamped, which holds the beam's end node in translation and
//   rotation.
//
//   The cap is statically determinate: however it deforms, the joint hands
//   the beam the shear force P and the moment P·c. The element solves a
//   prismatic Timoshenko beam under end loads exactly (interdependent
//   interpolation, Felippa IFEM ch. 13), so the beam end deflects by
//
//     δ = −[ P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(κ·G·A) ],
//
//   the clamp takes the moment M = P·(L + c), and the extreme fibre at the
//   clamp carries σ = M·e/I, e its distance from the centroid. A and I are
//   the polygon's, which a triangle mesh of the section integrates exactly.
//   The shear coefficient κ is Cowper's (1966); KoFEM solves the section's
//   shear functions for its shear area instead, which differs from κ·A by a
//   few percent, and the shear term carries well under 3 % of δ. So δ is
//   checked twice: against the theory with Cowper's κ, to the band that
//   difference allows, and against the theory with the section's own shear
//   area, to solver precision. The clamp moment and the fibre stress do not
//   depend on the shear area and are checked to solver precision.

import { extrudedProfileStep, line } from "../../gallery/step-prism.mjs";
import { APP_STEEL } from "./recipe.mjs";

const E = APP_STEEL.young; // MPa
const nu = APP_STEEL.poisson;
const G = E / (2 * (1 + nu));

// The conjugate-gradient solve stops at a relative residual of 1e-8; the
// element itself adds no error. A check to solver precision allows 1e-7.
const SOLVER_PRECISION_PCT = 1e-5;
// KoFEM's shear area against Cowper's: his κ comes from a different
// averaging of the shear stress over the section.
const SHEAR_AREA_PCT = 3;

/**
 * @param {object} spec
 * @param {string} spec.id
 * @param {string} spec.name
 * @param {{ outline: [number, number][], area: number, inertia: number,
 *   centroid: [number, number], fibre: number, kappa: number,
 *   kappaFormula: string, side: [number, number], inputs: [string, number|string, string][],
 *   label: string }} spec.section
 *   outline counter-clockwise; inertia about the centroidal x axis; fibre
 *   the extreme fibre's distance from the centroid in y; side a point on
 *   a side face in the xy plane.
 * @param {number} spec.L   beam length (mm)
 * @param {number} spec.c   cap length (mm)
 * @param {number} spec.P   load (N)
 * @param {number} spec.size  max element size (mm): the cap's mesh and the
 *   beam's node spacing
 * @param {object} spec.page  summary and model text
 */
export function beamCantilever({ id, name, section, L, c, P, size, page }) {
  const { area, inertia, kappa, fibre } = section;
  const [cx, cy] = section.centroid;
  const bending =
    (P * L ** 3) / (3 * E * inertia) + (P * c * L ** 2) / (2 * E * inertia);
  const shear = (shearArea) => (P * L) / (G * shearArea);
  const moment = P * (L + c);
  const side = (z) => ({ at: [...section.side, z] });
  return {
    id,
    name,
    quantity: "beam end deflection δ",
    unit: "mm",
    tolPct: 0.05,
    figure: { field: "vonMises", unit: "MPa" },
    checks: (build) => {
      const [beam] = build.beams;
      if (!beam || build.beams.length !== 1)
        throw new Error(`${id}: the build has ${build.beams.length} beams`);
      const shearArea = shearAreaAlongY(beam.section);
      const clamp = build.result.reactions?.supports[0];
      if (!clamp) throw new Error(`${id}: the solve reported no reactions`);
      const { stress } = beam.surface;
      let fibreStress = -Infinity;
      for (let v = 2; v < stress.length; v += 6)
        fibreStress = Math.max(fibreStress, stress[v]);
      return [
        {
          quantity: "δ with the section's shear area Aₛ",
          unit: "mm",
          fe: build.fe,
          reference: -(bending + shear(shearArea)),
          formula: "−[P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(G·Aₛ)]",
          tolPct: SOLVER_PRECISION_PCT,
        },
        {
          quantity: "Clamp moment M",
          unit: "N·mm",
          // The reaction about the beam's end node: −M about x.
          fe: -clamp.moment[0],
          reference: moment,
          formula: "P·(L + c)",
          tolPct: SOLVER_PRECISION_PCT,
        },
        {
          quantity: "Extreme-fibre stress σzz at the clamp",
          unit: "MPa",
          fe: fibreStress,
          reference: (moment * fibre) / inertia,
          formula: "M·e / I",
          tolPct: SOLVER_PRECISION_PCT,
        },
        {
          quantity: "Shear area Aₛ",
          unit: "mm²",
          fe: shearArea,
          reference: kappa * area,
          formula: `κ·A, ${section.kappaFormula} (Cowper)`,
          tolPct: SHEAR_AREA_PCT,
        },
      ];
    },
    page: {
      ...page,
      inputs: [
        ["L", L, "mm"],
        ["c", c, "mm"],
        ...section.inputs,
        ["E", E, "MPa"],
        ["ν", nu, ""],
        ["P", P, "N"],
      ],
      supports: "The beam's end face z = 0 clamped (Ux, Uy, Uz).",
      loads: "P in −y as a force on the cap's end face z = L + c.",
      measured:
        "y-displacement of the beam's end node at the joint z = L; the clamp's reaction moment; σzz on the beam's surface.",
      source: "Timoshenko beam theory, Cowper's shear coefficient",
    },
    recipe: {
      step: () =>
        extrudedProfileStep(
          { outer: section.outline.map((p) => line(p)), holes: [] },
          L + c,
          name,
        ),
      splits: [{ mode: "bodies", origin: [0, 0, L], normal: [0, 0, 1] }],
      discretization: {
        kind: "mixed",
        bodies: [
          { body: side(L / 2), kind: "beam" },
          { body: side(L + c / 2), kind: "solid" },
        ],
      },
      mesh: { maxElementSize: size, order: 1 },
      material: APP_STEEL,
      supports: [
        {
          name: "Clamp",
          faces: [{ at: [cx, cy, 0] }],
          dofs: [0, 1, 2],
          value: 0,
        },
      ],
      loads: [
        {
          name: "Tip load",
          kind: "force",
          faces: [{ at: [cx, cy, L + c] }],
          components: [0, -P, 0],
        },
      ],
      readout: {
        quantityKey: "tipDeflection",
        // The beam's end node, at the centroid of the joint face.
        probe: {
          kind: "displacement",
          component: 1,
          at: [cx, cy, L],
          unit: "mm",
        },
        formula: "−[P·L³/(3·E·I) + P·c·L²/(2·E·I) + P·L/(κ·G·A)]",
        reference: -(bending + shear(kappa * area)),
      },
    },
  };
}

// The shear area for a force along global y: the section's principal axes
// are the section's y axis (sectionY) and z = axis × y, the axis along +z.
function shearAreaAlongY(section) {
  const [sx, sy] = section.sectionY;
  const [along1, along2] = section.shearAreas;
  if (Math.abs(Math.abs(sy) - 1) < 1e-9) return along1;
  // z = (0, 0, 1) × (sx, sy, 0) = (−sy, sx, 0)
  if (Math.abs(Math.abs(sx) - 1) < 1e-9) return along2;
  throw new Error(
    `the section's principal axes [${section.sectionY.join(", ")}] are not along x and y`,
  );
}
