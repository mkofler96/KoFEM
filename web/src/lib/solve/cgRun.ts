// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Drive a resumable CG solve from the Rust finite-element module
// (crates/kofem-wasm SolveRun) to convergence: log progress, hand control back
// to the worker's event loop now and then, and when the iteration budget runs
// out either ask the user to continue (residual still falling) or fail
// (stalled). Shared by the solid (AMG) and shell solves.

import type { CgLimitProgress } from "./contracts.js";
import { tr } from "../../i18n/useLocale.js";
import { solveMessages } from "../../i18n/messages/solve.js";
import { ClassifiedError } from "../workerError.js";
import { reportStage, type StageLog } from "../analysisProgress.js";

// Asked when the iteration budget runs out while the residual is still
// falling: resolves to the number of extra iterations, or 0 to stop. The
// worker routes it to the "continue solving?" dialog.
export type ContinuationPrompt = (progress: CgLimitProgress) => Promise<number>;

// The part of the Rust module's SolveRun this loop drives.
export interface CgRun {
  readonly iterations: number;
  readonly relativeResidual: number;
  readonly tolerance: number;
  advance(steps: number): boolean;
  stillDescending(window: number): boolean;
}

export interface CgRunOptions {
  // Iterations before the user is first asked to continue.
  initialBudget: number;
  // Progress is logged every this many iterations.
  logEvery: number;
  // Prefix of the progress lines, e.g. "[amg]".
  tag: string;
  // performance.now() when the solve started, for the elapsed time.
  started: number;
}

// How long the solve may run without handing control back to the worker's
// event loop, so messages (a continuation answer) are never starved.
const YIELD_AFTER_MS = 200;

export async function iterateToConvergence(
  run: CgRun,
  { initialBudget, logEvery, tag, started }: CgRunOptions,
  askToContinue: ContinuationPrompt,
  log: StageLog,
): Promise<void> {
  if (!Number.isSafeInteger(initialBudget) || initialBudget <= 0)
    throw new Error(
      `The CG iteration limit must be a positive integer, got ${initialBudget}`,
    );
  // The stagnation window: the residual must have fallen over the last half
  // of the first budget, at least 2 and at most 100 iterations, to count as
  // still descending; a shorter one mistakes CG's non-monotone residual for a
  // stall.
  const window = Math.min(100, Math.max(2, Math.floor(initialBudget / 2)));
  let limit = initialBudget;
  let budget = initialBudget;
  let waitedMs = 0;
  let lastYield = performance.now();
  for (;;) {
    // Stop at the next multiple of logEvery (or the budget), so progress
    // lines keep their cadence after a pause at an arbitrary budget.
    const steps = Math.min(
      logEvery - (run.iterations % logEvery),
      limit - run.iterations,
    );
    const converged = run.advance(steps);
    if (converged) return;
    if (run.iterations % logEvery === 0) {
      log(
        `${tag} CG iteration ${String(run.iterations).padStart(4)}: relative residual ${run.relativeResidual.toExponential(3)}`,
      );
      reportStage(log, {
        stage: "iterating",
        iteration: run.iterations,
        relativeResidual: run.relativeResidual,
        tolerance: run.tolerance,
      });
    }
    if (run.iterations >= limit) {
      if (!run.stillDescending(window))
        throw new ClassifiedError(
          tr(solveMessages).cgNotConverged(
            run.relativeResidual.toExponential(3),
            run.iterations,
            run.tolerance.toExponential(0),
          ),
          // The class FemError::NotConverged has (failure_class.rs).
          { category: "numerical", reason: "not_converged" },
        );
      const asked = performance.now();
      const extra = await askToContinue({
        iterations: run.iterations,
        relativeResidual: run.relativeResidual,
        target: run.tolerance,
        elapsedSeconds: (asked - started - waitedMs) / 1000,
        suggestedIterations: budget,
      });
      waitedMs += performance.now() - asked;
      lastYield = performance.now();
      if (extra === 0) throw new Error(tr(solveMessages).stoppedByUser);
      if (!Number.isSafeInteger(extra) || extra < 0 || extra > 1_000_000)
        throw new Error(
          "Extra CG iterations must be an integer from 1 to 1000000",
        );
      log(`Continuing the solve for ${extra} more iterations…`);
      budget = extra;
      limit += extra;
    } else if (performance.now() - lastYield >= YIELD_AFTER_MS) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
}
