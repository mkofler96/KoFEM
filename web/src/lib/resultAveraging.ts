// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// How an element field is taken to the nodes it is plotted at (KOF-428), a
// view setting of Results, as in Abaqus/CAE's result options:
// by patch recovery, by the volume-weighted mean, or not at all, each element
// keeping its own values. A node is averaged only where its elements' values
// differ by at most `threshold` (0 to 1) of the field's range, the range of
// the body when averaging stays inside bodies (`acrossBodies` false).
export const AVERAGING_METHODS = ["patch", "mean", "none"] as const;
export type AveragingMethod = (typeof AVERAGING_METHODS)[number];
export interface ResultAveraging {
  method: AveragingMethod;
  threshold: number;
  acrossBodies: boolean;
}
// The default: patch recovery at every node, across bodies, a smooth plot.
export const DEFAULT_AVERAGING: ResultAveraging = {
  method: "patch",
  threshold: 1,
  acrossBodies: true,
};
