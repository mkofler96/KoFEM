// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The static solve request for the model as it is in the store. The Solve
// panel (hooks/useSolver) and each level of the mesh refinement study
// (hooks/useRefinementStudy) send exactly this.

import type { ModelState } from "../../store/modelStore";
import type { SolvePayload } from "../../workers/solverTypes";
import { largeDeformationSetting } from "./largeDeformation";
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
  | "bcGroups"
  | "loadGroups"
  | "planeMesh"
>;

// A 2D model (KOF-522) sends its plane alone: its supports and loads are
// mapped to the section's edges, and the 3D arrays stay empty, so the route
// takes the plane solve. What else it carries (ties, couplings, a
// temperature, ...) goes along for the route to refuse by name.
export function solvePayload(s: SolveSource): SolvePayload {
  if (s.planeMesh)
    return {
      ...threeDimensional(s),
      nodes: [],
      elements: [],
      constraints: [],
      loads: [],
      surfaceLoads: [],
      surfaceTriangles: null,
      surfaceFaceIds: null,
      plane: planeSolveInput(s),
    };
  const refusal = volumeMeshOf2DRefusal(s.properties);
  if (refusal !== null) throw new Error(refusal);
  return threeDimensional(s);
}

function threeDimensional(s: SolveSource): SolvePayload {
  return {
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
