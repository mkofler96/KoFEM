// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What an example page's text reads from its convergence study
// (../convergence.mjs): one series' errors, and the direction they approach
// the reference from, which the text checks before it says so.

/** The errors (%) of the study's series of element order `order`. */
export function seriesErrors(page, study, order) {
  if (!study) throw new Error(`${page}: the page needs its study`);
  const series = study.series.find((s) => s.order === order);
  if (!series) throw new Error(`${page}: the study has no P${order} series`);
  return series.points.map((p) => p.errPct);
}

/** Every level below the reference, and each finer one closer to it. */
export function risesFromBelow(errs) {
  return errs.every((err, k) => err < 0 && (k === 0 || err > errs[k - 1]));
}

/** Every level above the reference, and each finer one closer to it. */
export function fallsFromAbove(errs) {
  return errs.every((err, k) => err > 0 && (k === 0 || err < errs[k - 1]));
}
