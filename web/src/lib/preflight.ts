// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * A pre-flight row: whether it passes, or null while it is still being
 * checked (KOF-630), what it says, and the detail that goes on hover
 * (KOF-633).
 */
export type Check = [boolean | null, string, string?];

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
  const failing = caseChecks.filter(([ok]) => ok !== true);
  return [
    [caseRow[0] === true && failing.length === 0, caseRow[1]],
    ...failing,
    ...own,
  ];
}
