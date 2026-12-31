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

/** The loads the view draws: all of the model's, and the shown case's only
 *  while a load case is open or Results shows what it did. */
export function drawnLoads({
  loadGroups,
  activeLoadCaseId,
  treeSelection: { group, target },
}: Pick<
  ModelState,
  "loadGroups" | "activeLoadCaseId" | "treeSelection"
>): NamedLoadGroup[] {
  const oneCase =
    group === "results" ||
    (target.type === "item" && target.kind === "loadCase");
  return oneCase ? loadsInCase(loadGroups, activeLoadCaseId) : loadGroups;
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

/** Back to the one case of a new model. */
export function resetLoadCases(
  s: Pick<
    ModelState,
    "loadCases" | "activeLoadCaseId" | "nextLoadCaseId" | "loadCaseResults"
  >,
): void {
  s.loadCases = [];
  s.activeLoadCaseId = null;
  s.nextLoadCaseId = 1;
  s.loadCaseResults = [];
}

/** The load case `id`, which must exist. */
export function requireCase(
  s: Pick<ModelState, "loadCases">,
  id: number,
): LoadCase {
  const found = s.loadCases.find((c) => c.id === id);
  if (!found) throw new Error(`the model has no load case ${id}`);
  return found;
}
