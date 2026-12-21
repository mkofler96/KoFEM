// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a topology optimization reached its optimum (KOF-412). A run that
// stops at its iteration limit, or that the user cancels (KOF-629), leaves a
// design that is not a finished one: Results and the Optimize panel say so,
// and offer to run again.

import { tr } from "../i18n/useLocale";
import { optimizeMessages } from "../i18n/messages/optimize";

// How a run ended: at its optimum, at its iteration limit (KOF-412), or
// cancelled by the user, who kept its last design (KOF-629).
export type TopologyOutcome = "converged" | "limit" | "cancelled";

export interface TopOptConvergence {
  outcome: TopologyOutcome;
  // The iterations the run took; at the limit when it stopped there, the
  // last one streamed when it was cancelled.
  iterations: number;
}

// The outcome of a run that ended by itself.
export function finishedOutcome(converged: boolean): TopologyOutcome {
  return converged ? "converged" : "limit";
}

// The notice for a run that stopped at its limit or was cancelled, or null
// for a converged run.
export function notConvergedNotice(run: TopOptConvergence): string | null {
  switch (run.outcome) {
    case "converged":
      return null;
    case "limit":
      return tr(optimizeMessages).notConverged(run.iterations);
    case "cancelled":
      return cancelledNotice(run.iterations);
  }
}

export function cancelledNotice(iterations: number): string {
  return tr(optimizeMessages).cancelledAt(iterations);
}

// The iteration limit "Run again" gives a run: twice a capped one's, the same
// for a cancelled one, which the user stopped before its limit.
export function rerunIterationLimit(
  run: TopOptConvergence,
  maxIterations: string,
): string {
  switch (run.outcome) {
    case "converged":
      throw new Error(
        "rerunIterationLimit: the optimization converged — nothing to run again",
      );
    case "limit":
      return String(raisedIterationLimit(run.iterations));
    case "cancelled":
      return maxIterations;
  }
}

// The limit a rerun of a capped run gets: twice the one it stopped at.
export function raisedIterationLimit(iterations: number): number {
  if (!Number.isInteger(iterations) || iterations <= 0)
    throw new Error(
      `raisedIterationLimit: expected a whole number of iterations > 0, got ${iterations}`,
    );
  return 2 * iterations;
}
