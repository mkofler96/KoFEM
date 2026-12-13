// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { createStore } from "zustand/vanilla";
import { useModelStore } from "../store/modelStore";
import type { AnalysisState } from "./analysisFile";

// Unsaved work (KOF-619): the parts of the analysis file that differ from the
// last opened or saved state. Everything that drops the model (a reload, a
// closed tab, a link to the site, "New analysis") asks by this one rule.

// Whether a part of the analysis file is the user's work. The compiler asks
// for an answer here whenever the file gains a part.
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
  temperature: true,
  stepSurface: true,
  interfaces: true,
  meshRemovedInterfaceIds: true,
  volMesh: true,
  surfaceTriangles: true,
  surfaceFaceIds: true,
  midSurfaceLinks: true,
  shellRoutes: true,
  planeMesh: true,
  result: true,
  topOpt: true,
  elementOrder: true,
  largeDeformation: true,
  loadIncrements: true,
  generalContact: true,
  handCheck: true,
  faceSizes: true,
  meshSizes: true,
  // What was on screen: the step, the view and the result field.
  mode: false,
  viewRepr: false,
  resultType: false,
  // Counters that only follow the lists above.
  nextBcGroupId: false,
  nextLoadGroupId: false,
  nextTieGroupId: false,
  nextContactGroupId: false,
  nextCouplingGroupId: false,
  nextFaceEntryId: false,
  nextMatId: false,
};
const WORK = (Object.keys(IS_WORK) as (keyof AnalysisState)[]).filter(
  (part) => IS_WORK[part],
);

// The store is immutable: a part that did not change is the same object, so
// comparing references covers a mesh of any size at no cost. The saved objects
// are held weakly, so a replaced mesh is freed and not kept for the comparison;
// one that is gone is not the current one either.
type Remembered = { is(current: unknown): boolean };
function remember(value: unknown): Remembered {
  if (typeof value !== "object" || value === null)
    return { is: (current) => Object.is(current, value) };
  const held = new WeakRef(value);
  return { is: (current) => held.deref() === current };
}
const rememberWork = (state: AnalysisState) =>
  new Map(WORK.map((part) => [part, remember(state[part])]));

const saved = createStore(() => ({
  work: rememberWork(useModelStore.getState()),
}));

/** `state` is what a file holds now: just saved, just opened, or empty. */
export function markSaved(state: AnalysisState): void {
  saved.setState({ work: rememberWork(state) });
}

export function hasUnsavedWork(): boolean {
  const state: AnalysisState = useModelStore.getState();
  for (const [part, value] of saved.getState().work)
    if (!value.is(state[part])) return true;
  return false;
}

/** Ask before unsaved work is dropped. True when there is none, or on OK. */
export function confirmDiscard(question: string): boolean {
  return !hasUnsavedWork() || window.confirm(question);
}

let leaveConfirmed = false;

/**
 * `confirmDiscard` for a step that leaves the page: the browser then does not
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
 * only while there is some: the listener alone can keep a browser from
 * restoring the page at once on "back".
 */
export function guardUnsavedWork(): () => void {
  const listen = () => {
    if (hasUnsavedWork())
      window.addEventListener("beforeunload", askBeforeUnload);
    else window.removeEventListener("beforeunload", askBeforeUnload);
  };
  const stop = [useModelStore.subscribe(listen), saved.subscribe(listen)];
  listen();
  return () => {
    for (const unsubscribe of stop) unsubscribe();
    window.removeEventListener("beforeunload", askBeforeUnload);
  };
}
