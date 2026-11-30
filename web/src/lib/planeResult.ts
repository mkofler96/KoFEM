// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The out-of-plane result of a 2D solve (KOF-522): σzz = ν(σxx + σyy) under
// plane strain, εzz = −ν/E·(σxx + σyy) under plane stress, z along the
// plane's normal. The stress tensors of a 2D result already hold σzz in the
// model's axes; this is the component along the normal, under its own name,
// and the strain, which is no stress. No store or React imports, so the
// solve, the result fields and the analysis file can all use it.

import {
  PLANE_STRESS_STRIDE,
  type PlaneIdealisation,
  type PlaneSolveInput,
  type PlaneSolveResult,
} from "./solve/planeRust";
import { uniformStress, type ElementStress } from "./stressFields";

export const PLANE_FIELDS = [
  "Out-of-plane stress σzz",
  "Out-of-plane strain εzz",
] as const;
export type PlaneField = (typeof PLANE_FIELDS)[number];

export const isPlaneField = (field: string): field is PlaneField =>
  (PLANE_FIELDS as readonly string[]).includes(field);

// One value per triangle corner, the corners in each triangle's node order.
export interface PlaneResult {
  idealisation: PlaneIdealisation;
  outOfPlane: Float64Array;
}

/** The field a 2D result of `idealisation` offers. */
export function planeFieldOf(idealisation: PlaneIdealisation): PlaneField {
  return idealisation === "plane_strain"
    ? "Out-of-plane stress σzz"
    : "Out-of-plane strain εzz";
}

// Where σzz and εzz sit in a corner state of the plane solve.
const SIGMA_ZZ = 3;
const EPSILON_ZZ = 4;

/** The out-of-plane value of each corner state (planeRust's cornerStress):
 *  σzz under plane strain, εzz under plane stress. */
export function outOfPlaneOf(
  cornerStress: Float64Array,
  idealisation: PlaneIdealisation,
): Float64Array {
  const at = idealisation === "plane_strain" ? SIGMA_ZZ : EPSILON_ZZ;
  const out = new Float64Array(cornerStress.length / PLANE_STRESS_STRIDE);
  for (let k = 0; k < out.length; k++)
    out[k] = cornerStress[PLANE_STRESS_STRIDE * k + at];
  return out;
}

/** A plane solve's result as the app holds a solve's result: three
 *  translations per vertex of the 2D mesh (a quadratic solve's midpoint
 *  nodes stay in the solve), one stress tensor per triangle corner on every
 *  surface, the von Mises stress per triangle, and the out-of-plane value. */
export function planeSolveResult(
  plane: PlaneSolveInput,
  result: PlaneSolveResult,
): {
  displacements: Float64Array;
  vonMises: Float64Array;
  stress: ElementStress;
  plane: PlaneResult;
} {
  const vertices = plane.mesh.vertices.length / 3;
  return {
    displacements: result.translations.slice(0, 3 * vertices),
    vonMises: result.vonMises,
    stress: uniformStress(result.stressTensors),
    plane: {
      idealisation: plane.idealisation,
      outOfPlane: outOfPlaneOf(result.cornerStress, plane.idealisation),
    },
  };
}
