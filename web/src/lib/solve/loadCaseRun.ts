// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A static solve under several load cases (KOF-685). The cases share the
// supports, so the matrix is assembled, constrained and preconditioned once
// and each case is a CG run on it (SolveRun.nextLoad), with the result a
// solve of its own would have.

import type { ElasticSolution, SolveRun } from "../../wasm/fem/kofem_wasm.js";
import type { StageLog } from "../analysisProgress.js";
import {
  iterateToConvergence,
  type CgRun,
  type CgRunOptions,
  type ContinuationPrompt,
} from "./cgRun.js";
import { release } from "./rustFailure.js";

/** The load cases a solve goes through, at least one. */
export interface SolveCases<L> {
  count: number;
  /** What loads case `index`. */
  loads: (index: number) => L;
  /** The solve of case `index` starts. */
  begin: (index: number) => void;
  /** Does work that is of case `index` alone, so that its failure can name
   *  the case. */
  of: <T>(index: number, work: () => T | Promise<T>) => Promise<T>;
}

/** The one case of a model without load cases. */
export const oneCase = <L>(loads: L): SolveCases<L> => ({
  count: 1,
  loads: () => loads,
  begin: () => undefined,
  of: async (_index, work) => await work(),
});

/** `cases` with the loads as `read` turns them into a solver's. */
export const mapCases = <L, M>(
  cases: SolveCases<L>,
  read: (loads: L) => M,
): SolveCases<M> => ({ ...cases, loads: (index) => read(cases.loads(index)) });

/** Runs `solve` for each case in turn, for what shares no system; it takes
 *  when the case's work began, `started` for the first. */
export async function eachCase<L, T>(
  cases: SolveCases<L>,
  solve: (loads: L, started: number) => Promise<T>,
  started: number,
): Promise<T[]> {
  const results: T[] = [];
  for (let index = 0; index < cases.count; index++) {
    cases.begin(index);
    const from = index === 0 ? started : performance.now();
    results.push(await cases.of(index, () => solve(cases.loads(index), from)));
  }
  return results;
}

export interface SharedSolve<L, T> {
  cases: SolveCases<L>;
  /** The load vector of a case, as `start` takes it. */
  forces: (loads: L) => Float64Array;
  /** Sets the system up, with the first case's forces on it. */
  start: (forces: Float64Array) => SolveRun;
  /** `started` is when the first case's work began. */
  cg: CgRunOptions;
  askToContinue: ContinuationPrompt;
  log: StageLog;
  /** The log line of a converged case. */
  converged: (run: CgRun, seconds: number) => string;
  /** The result of a case. Runs once every case is solved: until then the
   *  run holds the model's matrix, which the reactions need. */
  read: (solution: ElasticSolution, forces: Float64Array, index: number) => T;
}

/** Solves every case on the system `start` sets up. */
export async function solveOnSharedSystem<L, T>({
  cases,
  forces: forcesOf,
  start,
  cg,
  askToContinue,
  log,
  converged,
  read,
}: SharedSolve<L, T>): Promise<T[]> {
  const applied: Float64Array[] = [];
  const solutions: ElasticSolution[] = [];
  const load = (index: number) =>
    cases.of(index, () => {
      const forces = forcesOf(cases.loads(index));
      applied.push(forces);
      return forces;
    });
  let { started } = cg;
  try {
    const run = start(await load(0));
    let finished = false;
    try {
      for (let index = 0; index < cases.count; index++) {
        if (index > 0) {
          started = performance.now();
          const forces = await load(index);
          solutions.push(await cases.of(index, () => run.nextLoad(forces)));
        }
        cases.begin(index);
        await cases.of(index, () =>
          iterateToConvergence(run, { ...cg, started }, askToContinue, log),
        );
        log(converged(run, (performance.now() - started) / 1000));
      }
      finished = true;
      solutions.push(run.finish());
    } finally {
      // finish() consumes the run; free it only when it was not reached.
      if (!finished) release(run);
    }
    const results: T[] = [];
    for (const [index, solution] of solutions.entries())
      results.push(
        await cases.of(index, () => read(solution, applied[index], index)),
      );
    return results;
  } finally {
    solutions.forEach(release);
  }
}

/** The log line of a converged shell, mixed or 2D solve. */
export const convergedLine =
  (tag: string) =>
  (run: CgRun, seconds: number): string =>
    `${tag} converged: ${run.iterations} iterations, relative residual ` +
    `${run.relativeResidual.toExponential(3)}, ${seconds.toFixed(2)} s`;

/** The loads in the log line of an assembled model: `count` of one case. */
export const loadsNote = (
  cases: Pick<SolveCases<unknown>, "count">,
  count: number,
): string =>
  cases.count === 1 ? `${count} loads` : `${cases.count} load cases`;

/** The result of a solve of one case. */
export function onlyResult<T>(results: T[]): T {
  const [result, ...others] = results;
  if (result === undefined || others.length > 0)
    throw new Error(`a solve of one case gave ${results.length} results`);
  return result;
}
