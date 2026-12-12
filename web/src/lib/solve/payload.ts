// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The static solve request for the model as it is in the store. The Solve
// panel (hooks/useSolver) and each level of the mesh refinement study
// (hooks/useRefinementStudy) send exactly this.

import type { ModelState } from "../../store/modelStore";
import type {
  PlaneSolveModel,
  PlaneSolvePayload,
  SolvePayload,
  VolumeSolvePayload,
} from "../../workers/solverTypes";
import type { PlaneSolveInput } from "./planeRust";
import { largeDeformationSetting } from "./largeDeformation";
import { generalContactSetting } from "../contact";
import { planeSolveInput } from "./planePayload";
import { volumeMeshOf2DRefusal } from "../planeModel";

export type SolveSource = Pick<
  ModelState,
  | "nodes"
  | "elements"
  | "materials"
  | "properties"
  | "constraints"
  | "loads"
  | "surfaceLoads"
  | "temperature"
  | "elementOrder"
  | "solverMethod"
  | "tieGroups"
  | "couplingGroups"
  | "contactGroups"
  | "surfaceTriangles"
  | "surfaceFaceIds"
  | "largeDeformation"
  | "loadIncrements"
  | "generalContact"
  | "contactLimit"
  | "finiteSliding"
  | "bcGroups"
  | "loadGroups"
  | "planeMesh"
>;

// A 2D model (KOF-522) sends its plane, with its supports and loads mapped
// to the section's edges, and no 3D mesh. What else it carries (ties,
// couplings, a temperature, ...) goes along for the route to refuse by name.
export function solvePayload(s: SolveSource): SolvePayload {
  if (s.planeMesh) return planePayload(s);
  const refusal = volumeMeshOf2DRefusal(s.properties);
  if (refusal !== null) throw new Error(refusal);
  return threeDimensional(s);
}

// What a 2D model is besides its plane (KOF-522): what the route refuses for
// 2D by name. The one place a PlaneSolveModel is made, for the solve, the
// Solve panel's route and its rigid-body check.
export type PlaneModelContext = Omit<PlaneSolveModel, "kind" | "plane">;

export function planeSolveModel(
  plane: PlaneSolveInput,
  context: PlaneModelContext,
): PlaneSolveModel {
  return {
    kind: "plane",
    materials: context.materials,
    properties: context.properties,
    temperature: context.temperature,
    tieGroups: context.tieGroups,
    couplings: context.couplings,
    contacts: context.contacts,
    generalContact: context.generalContact,
    largeDeformation: context.largeDeformation,
    plane,
  };
}

function planePayload(s: SolveSource): PlaneSolvePayload {
  return {
    ...planeSolveModel(planeSolveInput(s), {
      materials: s.materials,
      properties: s.properties,
      temperature: s.temperature,
      tieGroups: s.tieGroups,
      couplings: s.couplingGroups,
      contacts: s.contactGroups,
      generalContact: generalContactSetting(s.generalContact, s.contactLimit),
      largeDeformation: largeDeformationSetting(
        s.largeDeformation,
        s.loadIncrements,
      ),
    }),
    solverMethod: s.solverMethod,
  };
}

function threeDimensional(s: SolveSource): VolumeSolvePayload {
  return {
    kind: "volume",
    nodes: s.nodes,
    elements: s.elements,
    materials: s.materials,
    properties: s.properties,
    constraints: s.constraints,
    loads: s.loads,
    surfaceLoads: s.surfaceLoads,
    temperature: s.temperature,
    elementOrder: s.elementOrder,
    solverMethod: s.solverMethod,
    tieGroups: s.tieGroups,
    couplings: s.couplingGroups,
    contacts: s.contactGroups,
    generalContact: generalContactSetting(s.generalContact, s.contactLimit),
    finiteSliding: s.finiteSliding,
    // Surface mesh + CAD face ids drive auto-shell idealisation of thin
    // bodies in the worker's coupled solve.
    surfaceTriangles: s.surfaceTriangles,
    surfaceFaceIds: s.surfaceFaceIds,
    largeDeformation: largeDeformationSetting(
      s.largeDeformation,
      s.loadIncrements,
    ),
  };
}
