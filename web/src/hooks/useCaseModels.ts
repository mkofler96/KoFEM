// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useLocale } from "../i18n/useLocale";
import { caseModels, type CaseModel } from "../lib/solve/staticCases";
import { useModelStore, type ModelState } from "../store/modelStore";

const solvedModel = (s: ModelState) => ({
  nodes: s.nodes,
  elements: s.elements,
  materials: s.materials,
  properties: s.properties,
  constraints: s.constraints,
  loads: s.loads,
  surfaceLoads: s.surfaceLoads,
  bcGroups: s.bcGroups,
  loadGroups: s.loadGroups,
  loadCases: s.loadCases,
  activeLoadCaseId: s.activeLoadCaseId,
  planeMesh: s.planeMesh,
  temperature: s.temperature,
  acceleration: s.acceleration,
  elementOrder: s.elementOrder,
  solverMethod: s.solverMethod,
  tieGroups: s.tieGroups,
  couplingGroups: s.couplingGroups,
  contactGroups: s.contactGroups,
  generalContact: s.generalContact,
  largeDeformation: s.largeDeformation,
  loadIncrements: s.loadIncrements,
  // Surface mesh + CAD face ids drive auto-shell idealisation of thin bodies
  // in the worker's coupled solve.
  surfaceTriangles: s.surfaceTriangles,
  surfaceFaceIds: s.surfaceFaceIds,
  midSurfaceLinks: s.midSurfaceLinks,
  interfaces: s.interfaces,
  meshSuppressedIds: s.meshSuppressedIds,
  meshRemovedInterfaceIds: s.meshRemovedInterfaceIds,
});

export type SolvedModel = ReturnType<typeof solvedModel>;

/** The model the solves read, and the model under each of its load cases. The
 *  static solve (useSolver) and the topology optimizer (useTopOpt, KOF-611)
 *  read the same. */
export function useCaseModels(): {
  model: SolvedModel;
  cases: CaseModel<SolvedModel>[];
} {
  const model = useModelStore(useShallow(solvedModel));
  // A 2D model's refusal is in the user's language.
  const locale = useLocale();
  const cases = useMemo(() => caseModels(model), [model, locale]);
  return { model, cases };
}
