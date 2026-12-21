// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Whether a topology optimization reached its optimum (KOF-412). A run that
// stops at its iteration limit returns its last design, which is not a
// finished one: Results and the Optimize panel say so, and offer to run again
// with a higher limit.

import { tr } from "../i18n/useLocale";
import { formatSignificant } from "../i18n/numbers";
import { optimizeMessages } from "../i18n/messages/optimize";

export interface TopOptConvergence {
  converged: boolean;
  // The iterations the run took; at the limit when it did not converge.
  iterations: number;
}

// The notice for a run that stopped at its limit, or null for a converged run.
export function notConvergedNotice(run: TopOptConvergence): string | null {
  if (run.converged) return null;
  return tr(optimizeMessages).notConverged(run.iterations);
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
