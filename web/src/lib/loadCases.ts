// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Load cases (KOF-685): sets of loads that act on the part one at a time, on
// the same supports. A model has one until the user adds another, and then
// `loadCases` is empty and no load names a case. With two or more, every load
// names the cases it acts in, at least one. The solver arrays and the result
// in the store are those of the shown case (activeLoadCaseId, null while the
// model has one case).

import type { ModelState } from "../store/modelStore";
import type { NamedLoadGroup } from "../store/boundaryGroups";
import { rebuildLoads, rebuildSurfaceLoads } from "../store/boundaryRebuild";

export interface LoadCase {
  id: number;
  name: string;
  // Its weight in the mean compliance an optimization minimizes, > 0.
  weight: number;
}

/** The cases a load of a model with several acts in. */
export function casesOfLoad(group: NamedLoadGroup): number[] {
  if (group.loadCaseIds === undefined || group.loadCaseIds.length === 0)
    throw new Error(`load "${group.name}" acts in no load case`);
  return group.loadCaseIds;
}

/** The loads that act in case `id`, or all of them in the model's only case. */
export function loadsInCase<G extends NamedLoadGroup>(
  groups: readonly G[],
  id: number | null,
): G[] {
  return id === null
    ? [...groups]
    : groups.filter((group) => casesOfLoad(group).includes(id));
}

/** The names of the loads that act in case `id` only, and go with it. */
export function loadCaseDependents(
  groups: readonly NamedLoadGroup[],
  id: number,
): string[] {
  return groups
    .filter((group) => casesOfLoad(group).every((other) => other === id))
    .map((group) => group.name);
}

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
