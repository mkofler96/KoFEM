// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What an example page's text reads from its convergence study
// (../convergence.mjs): one series' errors and element sizes, the direction
// the errors approach the reference from, and how two series compare, which
// the text checks before it says so.

function seriesOf(page, study, order) {
  if (!study) throw new Error(`${page}: the page needs its study`);
  const series = study.series.find((s) => s.order === order);
  if (!series) throw new Error(`${page}: the study has no P${order} series`);
  return series;
}

/** The errors (%) of the study's series of element order `order`. */
export function seriesErrors(page, study, order) {
  return seriesOf(page, study, order).points.map((p) => p.errPct);
}

/** The maximum element size (mm) of each level of that series. */
export function seriesSizes(page, study, order) {
  return seriesOf(page, study, order).points.map((p) => p.maxElementSize);
}

/** Whether `closer` is nearer the reference than `farther` on every level. */
export function closerOnEveryMesh(closer, farther) {
  if (closer.length !== farther.length)
    throw new Error(`${closer.length} levels against ${farther.length}`);
  return closer.every((err, k) => Math.abs(err) < Math.abs(farther[k]));
}

/** Every level below the reference, and each finer one closer to it. */
export function risesFromBelow(errs) {
  return errs.every((err, k) => err < 0 && (k === 0 || err > errs[k - 1]));
}

/** Every level above the reference, and each finer one closer to it. */
export function fallsFromAbove(errs) {
  return errs.every((err, k) => err > 0 && (k === 0 || err < errs[k - 1]));
}
