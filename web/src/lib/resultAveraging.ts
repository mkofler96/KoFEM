// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { intlTag } from "../i18n/useLocale";
import { parseDecimal } from "../i18n/numbers";

// How Results takes an element field to its nodes (KOF-428); the threshold
// is a share of the range from 0 to 1 (kofem_fem::AveragingOptions).
// "element" takes the mean for solid elements and a 2D model's quadratic
// triangles, and patch recovery for the other triangles
// (kofem_fem::NodalAveraging::ByElementType).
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
  const value = parseDecimal(text, intlTag());
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}
