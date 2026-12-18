// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each result plot keeps its own settings (lib/plotView). The store's
// legendRange, resultAveraging, deformScale and probes are the ones drawn:
// the shown plot's, copied from it when it is shown (showPlot) and written
// back to it with every change, through editView. Every change goes through
// here, so the drawn settings and the shown plot's cannot drift apart.

import type { ModelState } from "./modelStore";
import { newPlotView, type PlotView } from "../lib/plotView";

function shownPlot(s: ModelState) {
  return s.resultPlots.find((p) => p.id === s.shownPlotId);
}

/** Draw `view`: its range for the field on show, and its averaging,
 *  deformation scale and probes. */
export function drawView(s: ModelState, view: PlotView): void {
  const range = view.legendRanges[s.resultType];
  s.legendRange = range === undefined ? null : { ...range };
  s.resultAveraging = { ...view.averaging };
  s.deformScale = { ...view.deformScale };
  s.probes = view.probes.map((probe) => ({ ...probe }));
}

// The drawn settings, as a plot holds them: with no plot shown there is
// nothing else to keep them in.
function drawnView(s: ModelState): PlotView {
  return {
    legendRanges:
      s.legendRange === null ? {} : { [s.resultType]: { ...s.legendRange } },
    averaging: { ...s.resultAveraging },
    deformScale: { ...s.deformScale },
    probes: s.probes.map((probe) => ({ ...probe })),
  };
}

/** Change the shown plot's settings with `edit` and draw them; with no plot
 *  shown, the drawn settings. */
export function editView(s: ModelState, edit: (view: PlotView) => void): void {
  const plot = shownPlot(s);
  const view = plot?.view ?? drawnView(s);
  edit(view);
  drawView(s, view);
}

/** Draw the shown plot's settings for the field on show. With no plot
 *  shown there is no range kept for that field, so none is drawn. */
export function redrawField(s: ModelState): void {
  const plot = shownPlot(s);
  if (plot) drawView(s, plot.view);
  else s.legendRange = null;
}

/** Change every plot's settings and the drawn ones with `edit`: for a change
 *  of the model all plots read, such as new geometry. */
export function editEveryView(
  s: ModelState,
  edit: (view: PlotView) => void,
): void {
  for (const plot of s.resultPlots) edit(plot.view);
  const plot = shownPlot(s);
  if (plot) drawView(s, plot.view);
  else editView(s, edit);
}

/** Draw a new plot's settings: for a new or loaded model, whose plots start
 *  afresh. */
export function drawNewView(s: ModelState): void {
  drawView(s, newPlotView());
}
