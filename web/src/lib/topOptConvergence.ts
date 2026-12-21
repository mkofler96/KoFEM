// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a topology optimization reached its optimum (KOF-412). A run that
// stops at its iteration limit returns its last design, which is not a
// finished one: Results and the Optimize panel say so, and offer to run again
// with a higher limit.

import { tr } from "../i18n/useLocale";
import { optimizeMessages } from "../i18n/messages/optimize";
import type { TopologyOutcome } from "../i18n/messages/report";

export interface TopOptConvergence {
  converged: boolean;
  // The iterations the run took; at the limit when it did not converge, the
  // last one streamed when it was cancelled.
  iterations: number;
  // The user cancelled the run and kept its last design (KOF-629). Optional:
  // a design made before then has none. A cancelled design never converged.
  cancelled?: boolean;
}

// The notice for a run that stopped at its limit or was cancelled, or null
// for a converged run.
export function notConvergedNotice(run: TopOptConvergence): string | null {
  if (run.cancelled === true) return cancelledNotice(run.iterations);
  if (run.converged) return null;
  return tr(optimizeMessages).notConverged(run.iterations);
}

export function topOptOutcome(run: TopOptConvergence): TopologyOutcome {
  if (run.cancelled === true) return "cancelled";
  return run.converged ? "converged" : "limit";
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
  if (run.converged)
    throw new Error(
      "rerunIterationLimit: the optimization converged — nothing to run again",
    );
  return run.cancelled === true
    ? maxIterations
    : String(raisedIterationLimit(run.iterations));
}

// The limit a rerun of a capped run gets: twice the one it stopped at.
export function raisedIterationLimit(iterations: number): number {
  if (!Number.isInteger(iterations) || iterations <= 0)
    throw new Error(
      `raisedIterationLimit: expected a whole number of iterations > 0, got ${iterations}`,
    );
  return 2 * iterations;
}
