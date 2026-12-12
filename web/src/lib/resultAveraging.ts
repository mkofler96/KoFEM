// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { intlTag, tr } from "../i18n/useLocale";
import { resultsMessages } from "../i18n/messages/results";

// How Results takes an element field to its nodes (KOF-428); the threshold
// is a share of the range from 0 to 1 (kofem_fem::AveragingOptions).
// "element" takes the mean for solid elements and patch recovery for
// triangles (kofem_fem::NodalAveraging::ByElementType).
export const AVERAGING_METHODS = ["element", "mean", "patch", "none"] as const;
export type AveragingMethod = (typeof AVERAGING_METHODS)[number];
export interface ResultAveraging {
  method: AveragingMethod;
  threshold: number;
  acrossBodies: boolean;
}
export const DEFAULT_AVERAGING: ResultAveraging = {
  method: "element",
  threshold: 1,
  acrossBodies: true,
};

/** The percent `text` holds, or null when it is not a number from 0 to 100. */
export function parsePercent(text: string): number | null {
  if (text.trim() === "") return null;
  const value = Number(text);
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

/** "N nodes averaged (no patch fit) · incl. max": where the mean stood in
 *  for patch recovery, and which of the field's extremes is among them. */
export function recoveryNote(
  count: number,
  extremes: { min: boolean; max: boolean },
): string {
  const text = tr(resultsMessages);
  const ends = [
    extremes.min ? text.min : null,
    extremes.max ? text.max : null,
  ].filter((end) => end !== null);
  return text.recoveryAveraged(
    count,
    new Intl.ListFormat(intlTag()).format(ends),
  );
}
