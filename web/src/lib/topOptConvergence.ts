// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a topology optimization reached its optimum (KOF-412). A run that
// stops at its iteration limit, or that the user cancels (KOF-629), leaves a
// design that is not a finished one: Results and the Optimize panel say so,
// and offer to run again.

import type { TopOptSettings } from "./solve/contracts.js";
import { tr } from "../i18n/useLocale";
import { formatSignificant } from "../i18n/numbers";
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

// Whether a run with this design checks that it still joins its loads to its
// supports: a level set at every step (KOF-629), SIMP once a projected run
// has converged to a crisp design (KOF-249).
export function checksLoadPath(run: {
  levelSet: boolean;
  projection: boolean;
  converged: boolean;
}): boolean {
  return run.levelSet || (run.projection && run.converged);
}

// A design whose run made the check, read from a file that does not say how
// it came out: one saved before KOF-671. SIMP settings that are not recorded
// are older than the projection.
export function lacksLoadPathCheck(design: {
  outcome: TopologyOutcome;
  levelSet?: Float64Array;
  run?: TopOptSettings;
  loadPathBroken?: boolean;
}): boolean {
  return (
    design.loadPathBroken === undefined &&
    checksLoadPath({
      levelSet: design.levelSet !== undefined,
      projection: design.run?.projection === true,
      converged: design.outcome === "converged",
    })
  );
}

// The notice for a design that no longer carries its load to the supports,
// or null for one that does. More iterations do not join it again: a level
// set needs a smaller ℓ (KOF-629), a crisp SIMP design a filter that spans
// more of the mesh (KOF-249). `intl` formats the length.
export function loadPathBrokenNotice(
  run: {
    loadPathBroken?: boolean;
    lengthScale?: number;
    levelSet?: Float64Array;
  },
  intl: string,
): string | null {
  if (run.loadPathBroken !== true) return null;
  if (run.lengthScale === undefined)
    throw new Error(
      "loadPathBrokenNotice: a design with a broken load path must carry its length scale",
    );
  const length = `${formatSignificant(run.lengthScale, 3, intl)} mm`;
  const text = tr(optimizeMessages);
  return run.levelSet === undefined
    ? text.loadPathBrokenFilter(length)
    : text.loadPathBroken(length);
}

// The limit a rerun of a capped run gets: twice the one it stopped at.
export function raisedIterationLimit(iterations: number): number {
  if (!Number.isInteger(iterations) || iterations <= 0)
    throw new Error(
      `raisedIterationLimit: expected a whole number of iterations > 0, got ${iterations}`,
    );
  return 2 * iterations;
}
