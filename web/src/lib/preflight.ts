// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/** A change the user can make from a pre-flight row, in one click (KOF-633). */
export interface CheckAction {
  label: string;
  run: () => void;
  disabled: boolean;
}

/**
 * A pre-flight row: whether it passes, or null while it is still being
 * checked (KOF-630), what it says, the detail that goes on hover (KOF-633),
 * and the fix it offers.
 */
export interface Check {
  ok: boolean | null;
  label: string;
  detail?: string;
  action?: CheckAction;
}

/**
 * The pre-flight of a study built on a static case, such as an optimization
 * (KOF-622). What the static case checks (mesh, material, supports, loads)
 * is its one row while it all passes; a failing check of the case is listed
 * after it, with its reason. Then the study's own rows, which the caller adds
 * only when they block.
 */
export function derivedStudyChecks(
  caseRow: Check,
  caseChecks: readonly Check[],
  own: readonly Check[],
): Check[] {
  const failing = caseChecks.filter(({ ok }) => ok !== true);
  return [
    { ok: caseRow.ok === true && failing.length === 0, label: caseRow.label },
    ...failing,
    ...own,
  ];
}
