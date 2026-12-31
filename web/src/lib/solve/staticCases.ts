// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The static solve under every load case (KOF-685). Each case is routed,
// checked and solved as the static case it is (staticCase.ts); a model with
// one case has one, itself.

import { loadCaseMessages } from "../../i18n/messages/loadCases";
import { tr } from "../../i18n/useLocale";
import type { SolvePayload } from "../../workers/solverTypes";
import type { SolverResult } from "../../store/resultsSlice";
import { useModelStore } from "../../store/modelStore";
import { loadCaseModels, type CaseSource } from "../loadCaseModels";
import type { LoadCase } from "../loadCases";
import { LoadCaseError, WorkerResetError } from "../workerError";
import { solvePayload, type SolveSource } from "./payload";
import { planeReading, type PlaneReading } from "./planePayload";
import { solveStatic, staticRoute } from "./staticCase";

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

/** Solves every case, one after the other. An error names the case it is
 *  from; a run no longer `wanted` ends with a WorkerResetError. */
export async function solveCases(
  cases: ReturnType<typeof payloadCases>,
  wanted: () => boolean,
  onCase: (line: string) => void,
): Promise<SolvedCase[]> {
  const solved: SolvedCase[] = [];
  for (const [index, { loadCase, model, routed, payload }] of cases.entries()) {
    if (loadCase !== null)
      onCase(
        tr(loadCaseMessages).solving(index + 1, cases.length, loadCase.name),
      );
    try {
      solved.push({
        loadCase,
        result: await solveStatic(model, payload, routed, wanted),
      });
    } catch (err) {
      throw inCase(loadCase, err);
    }
  }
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
