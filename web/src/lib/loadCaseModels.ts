// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { rebuildLoads, rebuildSurfaceLoads } from "../store/boundaryRebuild";
import type { ModelState } from "../store/modelStore";
import { loadsInCase, type LoadCase } from "./loadCases";

export type CaseSource = Pick<
  ModelState,
  | "loadCases"
  | "activeLoadCaseId"
  | "loadGroups"
  | "loads"
  | "surfaceLoads"
  | "elements"
  | "couplingGroups"
  | "midSurfaceLinks"
>;

/** The model under each load case, in order: what each case's solve reads.
 *  A model with one case is itself. */
export function loadCaseModels<M extends CaseSource>(
  model: M,
): { loadCase: LoadCase | null; model: M }[] {
  if (model.loadCases.length === 0) return [{ loadCase: null, model }];
  return model.loadCases.map((loadCase) => {
    const loadGroups = loadsInCase(model.loadGroups, loadCase.id);
    // The store holds the shown case's arrays already.
    if (loadCase.id === model.activeLoadCaseId)
      return { loadCase, model: { ...model, loadGroups } };
    return {
      loadCase,
      model: {
        ...model,
        loadGroups,
        loads: rebuildLoads(loadGroups, model.couplingGroups),
        surfaceLoads: rebuildSurfaceLoads(
          loadGroups,
          model.elements,
          model.couplingGroups,
          model.midSurfaceLinks,
        ),
      },
    };
  });
}
