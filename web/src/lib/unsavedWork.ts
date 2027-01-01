// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createStore } from "zustand/vanilla";
import { useModelStore } from "../store/modelStore";
import type { AnalysisState } from "./analysisFile";

// Unsaved work (KOF-619): the parts of the analysis file that differ from the
// last opened or saved state. Everything that drops the model (a reload, a
// closed tab, the update message's Reload, a link to the site, "New
// analysis") asks by this one rule.
//
// The rule reads the store, not its setters, so a new setter is covered by
// the part of the file it changes. A new part of the file is a type error
// here until it is decided whether it is work.

const IS_WORK: Record<keyof AnalysisState, boolean> = {
  modelName: true,
  nodes: true,
  elements: true,
  materials: true,
  properties: true,
  bcGroups: true,
  loadGroups: true,
  tieGroups: true,
  contactGroups: true,
  couplingGroups: true,
  waitingGroups: true,
  temperature: true,
  acceleration: true,
  stepSurface: true,
  interfaces: true,
  meshRemovedInterfaceIds: true,
  volMesh: true,
  surfaceTriangles: true,
  surfaceFaceIds: true,
  midSurfaceLinks: true,
  shellRoutes: true,
  planeMesh: true,
  // Read with the other load cases' (workPart).
  result: true,
  loadCases: true,
  topOpt: true,
  // A finished optimization took a run to make (KOF-632).
  densityResult: true,
  // Plots, their settings and probes are set up by hand (KOF-632).
  resultPlots: true,
  elementOrder: true,
  largeDeformation: true,
  loadIncrements: true,
  generalContact: true,
  handCheck: true,
  faceSizes: true,
  meshSizes: true,
  // What is on screen: the step, the view and the result field.
  mode: false,
  viewRepr: false,
  resultType: false,
  activeLoadCaseId: false,
  loadCaseResults: false,
  // Counters that only follow the lists above.
  nextBcGroupId: false,
  nextLoadGroupId: false,
  nextLoadCaseId: false,
  nextTieGroupId: false,
  nextContactGroupId: false,
  nextCouplingGroupId: false,
  nextFaceEntryId: false,
  nextMatId: false,
  // The CAD faces' measures follow the geometry imported with them, and its
  // edits the surface each of them leaves.
  cadFaces: false,
  geometryEdits: false,
  shownPlotId: false,
};
const WORK = (Object.keys(IS_WORK) as (keyof AnalysisState)[]).filter(
  (part) => IS_WORK[part],
);

// The store is immutable: a part that did not change is the same object, so
// comparing references covers a mesh of any size without reading it. The
// saved objects are held weakly, so a replaced mesh is freed rather than kept
// for the comparison; one that is gone cannot be the current one.
type Remembered = { is(current: unknown): boolean };
function remember(value: unknown): Remembered {
  if (typeof value !== "object" || value === null)
    return { is: (current) => Object.is(current, value) };
  const held = new WeakRef(value);
  return { is: (current) => held.deref() === current };
}
// A part as it counts as work: showing another load case swaps the result and
// changes nothing, so with several it is all of theirs.
const workPart = (state: AnalysisState, part: keyof AnalysisState): unknown =>
  part === "result" && state.loadCases.length > 0
    ? state.loadCaseResults
    : state[part];
const rememberWork = (state: AnalysisState) =>
  new Map(WORK.map((part) => [part, remember(workPart(state, part))]));

const saved = createStore(() => ({
  work: rememberWork(useModelStore.getState()),
}));

/**
 * Record `state` as what a file holds: the analysis just saved, the one just
 * opened, or a new empty one. Pass the store's state, not the parsed file:
 * opening copies some parts.
 */
export function markSaved(state: AnalysisState): void {
  saved.setState({ work: rememberWork(state) });
}

/**
 * Count `completed` as saved where `current` is: the app works out the rest
 * from the file itself, so nothing is lost with it. Call this before the store
 * takes `completed`, so the analysis never reads as changed in between.
 */
export function alsoSaved<Part extends keyof AnalysisState>(
  part: Part,
  current: AnalysisState[Part],
  completed: AnalysisState[Part],
): void {
  const { work } = saved.getState();
  const before = work.get(part);
  if (!before?.is(current)) return;
  const after = remember(completed);
  saved.setState({
    work: new Map(work).set(part, {
      is: (value) => before.is(value) || after.is(value),
    }),
  });
}

export function hasUnsavedWork(): boolean {
  const state: AnalysisState = useModelStore.getState();
  for (const [part, value] of saved.getState().work)
    if (!value.is(workPart(state, part))) return true;
  return false;
}

/** Ask before unsaved work is dropped. True when there is none, or on OK. */
export function confirmDiscard(question: string): boolean {
  return !hasUnsavedWork() || window.confirm(question);
}

let leaveConfirmed = false;

/**
 * `confirmDiscard` for a step that leaves the page, so the browser does not
 * ask a second time. Call `stayOnPage` if the page is not left after all.
 */
export function confirmLeave(question: string): boolean {
  if (!hasUnsavedWork()) return true;
  leaveConfirmed = window.confirm(question);
  return leaveConfirmed;
}

export function stayOnPage(): void {
  leaveConfirmed = false;
}

// Cancelling the event brings up the browser's own question.
function askBeforeUnload(event: BeforeUnloadEvent): void {
  if (leaveConfirmed) leaveConfirmed = false;
  else event.preventDefault();
}

/**
 * Have the browser ask before the page is left with unsaved work. It listens
 * only while there is some: a beforeunload listener can keep the browser
 * from restoring the page from its cache on "back".
 */
export function guardUnsavedWork(): () => void {
  const stop = followUnsavedWork((unsaved) => {
    if (unsaved) window.addEventListener("beforeunload", askBeforeUnload);
    else window.removeEventListener("beforeunload", askBeforeUnload);
  });
  return () => {
    stop();
    window.removeEventListener("beforeunload", askBeforeUnload);
  };
}

/** Call `tell` with whether there is unsaved work, now and on each change. */
export function followUnsavedWork(
  tell: (unsaved: boolean) => void,
): () => void {
  let told: boolean | null = null;
  const follow = () => {
    const unsaved = hasUnsavedWork();
    if (unsaved === told) return;
    told = unsaved;
    tell(unsaved);
  };
  const stop = [useModelStore.subscribe(follow), saved.subscribe(follow)];
  follow();
  return () => {
    for (const unsubscribe of stop) unsubscribe();
  };
}
