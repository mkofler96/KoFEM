// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What each result plot keeps of its own (KOF-631): the colour bar limits
// the user set, how the element field is averaged to the nodes, the
// deformation scale and the probes. Plain data (numbers, strings, arrays and
// records of them), so a plot can be written to and read from the analysis
// file as it is. No store or React imports.

import { DEFAULT_AVERAGING, type ResultAveraging } from "./resultAveraging";
import { AUTO_DEFORM_SCALE, type DeformScale } from "./deformScale";
import type { ResultProbe } from "./resultProbe";
import type { LegendRange, ResultType } from "../store/resultsSlice";

export interface PlotView {
  // The limits set for each field the plot has shown: a range in MPa means
  // nothing for a displacement, and one set for a field is there again when
  // the plot shows that field again. A field without one is drawn over its
  // own min and max.
  legendRanges: Partial<Record<ResultType, LegendRange>>;
  averaging: ResultAveraging;
  deformScale: DeformScale;
  probes: ResultProbe[];
}

/** A new plot's settings: automatic limits and scale, the default
 *  averaging, no probes. */
export function newPlotView(): PlotView {
  return {
    legendRanges: {},
    averaging: { ...DEFAULT_AVERAGING },
    deformScale: AUTO_DEFORM_SCALE,
    probes: [],
  };
}
