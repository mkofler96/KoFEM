// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Load-case slice (KOF-685): the model's load cases, which one is shown, and
// the results of all of them. See lib/loadCases for what a model with one
// case holds.

import { namesMessages } from "../i18n/messages/names";
import { tr } from "../i18n/useLocale";
import { casesOfLoad, type LoadCase } from "../lib/loadCases";
import { validGroupName } from "./boundaryGroups";
import { rebuildShownLoads } from "./boundarySlice";
import {
  invalidateDesign,
  invalidateResults,
  invalidateStaticResult,
} from "./invalidateResults";
import type { ModelState, SliceCreator } from "./modelStore";
import { applyTreeSelection, itemSelection } from "./viewSlice";
import { showStaticResult, type SolverResult } from "./resultsSlice";

export interface LoadCaseResult {
  loadCaseId: number;
  result: SolverResult;
}

export interface LoadCaseSlice {
  // Empty while the model has one case, else two or more.
  loadCases: LoadCase[];
  // The case whose loads and result are shown; null while there is one.
  activeLoadCaseId: number | null;
  nextLoadCaseId: number;
  // Every case's result, the shown one's among them (`result`); empty while
  // the model has one case or is not solved.
  loadCaseResults: LoadCaseResult[];

  // Adds a case without loads, shows it and opens its form. The first call names the case
  // the model has had too, with its loads in it.
  addLoadCase(): void;
  selectLoadCase(id: number): void;
  // Throws on a blank name (validGroupName).
  renameLoadCase(id: number, name: string): void;
  // Throws unless the weight is a number > 0.
  setLoadCaseWeight(id: number, weight: number): void;
  // Deletes the loads that act in no other case with it.
  deleteLoadCase(id: number): void;
  // Throws for a load that would act in no case.
  setLoadInCase(loadGroupId: number, id: number, acts: boolean): void;
  // Throws unless there is one result for every case.
  setLoadCaseResults(results: LoadCaseResult[]): void;
}

function requireCase(s: Pick<ModelState, "loadCases">, id: number): LoadCase {
  const found = s.loadCases.find((c) => c.id === id);
  if (!found) throw new Error(`the model has no load case ${id}`);
  return found;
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

/** Show case `id`: its loads, and its result if the model is solved. */
export function showLoadCase(s: ModelState, id: number): void {
  requireCase(s, id);
  if (s.activeLoadCaseId === id) return;
  // A refinement level on show is the solve of one case, on its own mesh.
  if (s.refinementLevelShown !== null) invalidateStaticResult(s);
  s.activeLoadCaseId = id;
  rebuildShownLoads(s);
  const solved = s.loadCaseResults.find((r) => r.loadCaseId === id);
  s.result = solved === undefined ? null : solved.result;
}

function newCase(s: ModelState): LoadCase {
  const id = s.nextLoadCaseId++;
  const loadCase = { id, name: tr(namesMessages).loadCase(id), weight: 1 };
  s.loadCases.push(loadCase);
  return loadCase;
}

export const createLoadCaseSlice: SliceCreator<LoadCaseSlice> = (set) => ({
  loadCases: [],
  activeLoadCaseId: null,
  nextLoadCaseId: 1,
  loadCaseResults: [],

  addLoadCase: () =>
    set((s) => {
      if (s.loadCases.length === 0) {
        const first = newCase(s);
        for (const group of s.loadGroups) group.loadCaseIds = [first.id];
      }
      const added = newCase(s);
      s.activeLoadCaseId = added.id;
      rebuildShownLoads(s);
      invalidateResults(s);
      applyTreeSelection(s, itemSelection("boundary", "loadCase", added.id));
    }),

  selectLoadCase: (id) => set((s) => showLoadCase(s, id)),

  // A name is not physics: the results and the design stand.
  renameLoadCase: (id, name) => {
    const valid = validGroupName(name);
    set((s) => {
      requireCase(s, id).name = valid;
    });
  },

  // Only the optimization reads the weights.
  setLoadCaseWeight: (id, weight) =>
    set((s) => {
      if (!(Number.isFinite(weight) && weight > 0))
        throw new Error(`a load case's weight must be > 0, got ${weight}`);
      const loadCase = requireCase(s, id);
      if (loadCase.weight === weight) return;
      loadCase.weight = weight;
      invalidateDesign(s);
    }),

  deleteLoadCase: (id) =>
    set((s) => {
      requireCase(s, id);
      s.loadCases = s.loadCases.filter((c) => c.id !== id);
      s.loadGroups = s.loadGroups.flatMap((group) => {
        const loadCaseIds = casesOfLoad(group).filter((c) => c !== id);
        return loadCaseIds.length === 0 ? [] : [{ ...group, loadCaseIds }];
      });
      if (s.loadCases.length === 1) {
        s.loadCases = [];
        s.activeLoadCaseId = null;
        for (const group of s.loadGroups) delete group.loadCaseIds;
      } else if (s.activeLoadCaseId === id)
        s.activeLoadCaseId = s.loadCases[0].id;
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  setLoadInCase: (loadGroupId, id, acts) =>
    set((s) => {
      requireCase(s, id);
      const group = s.loadGroups.find((g) => g.id === loadGroupId);
      if (!group) throw new Error(`the model has no load ${loadGroupId}`);
      const others = casesOfLoad(group).filter((c) => c !== id);
      if (!acts && others.length === 0)
        throw new Error(
          `load "${group.name}" must act in at least one load case`,
        );
      group.loadCaseIds = acts
        ? s.loadCases
            .map((c) => c.id)
            .filter((c) => c === id || others.includes(c))
        : others;
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  setLoadCaseResults: (results) =>
    set((s) => {
      const solved = (id: number) => results.find((r) => r.loadCaseId === id);
      if (
        results.length !== s.loadCases.length ||
        s.activeLoadCaseId === null ||
        !s.loadCases.every(({ id }) => solved(id))
      )
        throw new Error(
          `${results.length} results for ${s.loadCases.length} load cases: every load case needs its own`,
        );
      const shown = solved(s.activeLoadCaseId);
      if (!shown) throw new Error("the shown load case has no result");
      s.loadCaseResults = results;
      showStaticResult(s, shown.result);
    }),
});
