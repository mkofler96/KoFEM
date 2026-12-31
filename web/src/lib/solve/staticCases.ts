// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The static solve under every load case (KOF-685). Each case is routed and
// checked as the static case it is (staticCase.ts), and the worker solves them
// all on one model; a model with one case has one, itself.

import { loadCaseMessages } from "../../i18n/messages/loadCases";
import { tr } from "../../i18n/useLocale";
import type { SolvePayload } from "../../workers/solverTypes";
import type { SolverResult } from "../../store/resultsSlice";
import { useModelStore } from "../../store/modelStore";
import { loadCaseModels, type CaseSource } from "../loadCaseModels";
import type { LoadCase } from "../loadCases";
import {
  LoadCaseError,
  WorkerResetError,
  WorkerTaskError,
} from "../workerError";
import { sendToWorker } from "../../workers/sharedWorker";
import { solvePayload, type SolveSource } from "./payload";
import { planeReading, type PlaneReading } from "./planePayload";
import { caseResult, staticRoute, type SolvedFields } from "./staticCase";

export type CasesSource = SolveSource & CaseSource;

/** A load case with the model as its solve reads it. */
export interface CaseModel<M extends CasesSource = CasesSource> {
  loadCase: LoadCase | null;
  model: M;
  plane: PlaneReading;
}

/** Every load case of the model, at least one. */
export function caseModels<M extends CasesSource>(model: M): CaseModel<M>[] {
  return loadCaseModels(model).map((each) => ({
    ...each,
    plane: planeReading(each.model),
  }));
}

export interface RoutedCase<
  M extends CasesSource = CasesSource,
> extends CaseModel<M> {
  routed: ReturnType<typeof staticRoute>;
}

export const routedCases = <M extends CasesSource>(
  cases: CaseModel<M>[],
): RoutedCase<M>[] =>
  cases.map((each) => ({
    ...each,
    routed: staticRoute(each.model, each.plane),
  }));

/** The case on show, whose choice of solver and warnings the panel shows. */
export function shownCase<C extends { loadCase: LoadCase | null }>(
  cases: C[],
  activeLoadCaseId: number | null,
): C {
  const shown = cases.find(
    ({ loadCase }) =>
      (loadCase === null ? null : loadCase.id) === activeLoadCaseId,
  );
  if (!shown)
    throw new Error(`the model has no load case ${String(activeLoadCaseId)}`);
  return shown;
}

/** `message` about a load case, named where the model has several. */
export const aboutCase = (
  loadCase: LoadCase | null,
  message: string,
): string =>
  loadCase === null
    ? message
    : tr(loadCaseMessages).inCase(loadCase.name, message);

/** Why a case cannot be solved, or null. A refusal every case shares is of
 *  the model, and names none. */
export function casesRefusal(
  cases: readonly { loadCase: LoadCase | null; refusal: string | null }[],
): string | null {
  const refused = cases.find(({ refusal }) => refusal !== null);
  if (refused === undefined || refused.refusal === null) return null;
  return cases.every(({ refusal }) => refusal === refused.refusal)
    ? refused.refusal
    : aboutCase(refused.loadCase, refused.refusal);
}

export interface SolvedCase {
  loadCase: LoadCase | null;
  result: SolverResult;
}

/** The cases with what the worker solves of each. Throws where a case has
 *  none, as its refusal says before. */
export const payloadCases = (
  cases: RoutedCase[],
): (RoutedCase & { payload: SolvePayload })[] =>
  cases.map((each) => {
    try {
      return { ...each, payload: solvePayload(each.model) };
    } catch (err) {
      throw inCase(each.loadCase, err);
    }
  });

// A failure of one case of several, named; it stays what it is otherwise.
function inCase(loadCase: LoadCase | null, err: unknown): unknown {
  if (loadCase === null || err instanceof WorkerResetError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new LoadCaseError(aboutCase(loadCase, message), { cause: err });
}

// The cases as one request: they share all but their loads, so the worker
// sets the model up once. A model without load cases is solved as it is.
function solveRequest(cases: ReturnType<typeof payloadCases>): SolvePayload {
  const [{ loadCase, payload }] = cases;
  if (loadCase === null) return payload;
  return {
    ...payload,
    loadCases: cases.map(({ payload: each }) =>
      each.kind === "plane"
        ? { loads: [], surfaceLoads: [], plane: each.plane }
        : { loads: each.loads, surfaceLoads: each.surfaceLoads },
    ),
  };
}

/** Solves every case, one after the other. An error of one case names it; a
 *  run no longer `wanted` ends with a WorkerResetError. */
export async function solveCases(
  cases: ReturnType<typeof payloadCases>,
  wanted: () => boolean,
  onCase: (line: string) => void,
): Promise<SolvedCase[]> {
  const loadCaseAt = (index: number) => {
    const each = cases[index];
    if (each === undefined)
      throw new Error(`the solve named load case ${index} of ${cases.length}`);
    return each.loadCase;
  };
  const request = solveRequest(cases);
  // The worker transfers the solver's Float64Array buffers here zero-copy
  // (issue #166): they are stored as they are, no per-element copy.
  const answer = await sendToWorker<SolvedFields | { cases: SolvedFields[] }>(
    "solve",
    request,
    "solve",
    (index) => {
      const loadCase = loadCaseAt(index);
      if (loadCase !== null)
        onCase(
          tr(loadCaseMessages).solving(index + 1, cases.length, loadCase.name),
        );
    },
  ).catch((err: unknown) => {
    throw err instanceof WorkerTaskError && err.loadCase !== null
      ? inCase(loadCaseAt(err.loadCase), err)
      : err;
  });
  if (!wanted()) throw new WorkerResetError();
  const fields = "cases" in answer ? answer.cases : [answer];
  if (fields.length !== cases.length)
    throw new Error(
      `the solve gave ${fields.length} results for ${cases.length} load cases`,
    );
  const solved: SolvedCase[] = [];
  for (const [index, { loadCase, model, routed }] of cases.entries())
    solved.push({
      loadCase,
      result: await caseResult(model, fields[index], routed, wanted),
    });
  return solved;
}

/** The results into the store, where the shown case's is the result. */
export function storeCaseResults(solved: SolvedCase[]): void {
  const { setResult, setLoadCaseResults } = useModelStore.getState();
  const [first] = solved;
  if (solved.length === 1 && first.loadCase === null) setResult(first.result);
  else
    setLoadCaseResults(
      solved.map(({ loadCase, result }) => {
        if (loadCase === null)
          throw new Error("a result of several load cases names none");
        return { loadCaseId: loadCase.id, result };
      }),
    );
}
