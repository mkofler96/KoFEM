// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was computed from the model stands only until the model changes. Every
// setter that changes something a solve reads (the mesh, the groups, a
// material in use, a body's type) calls one of these, so a new kind of result
// is cleared everywhere by clearing it here.
//
// The mesh refinement study is not cleared: it is a record of solves that
// carries the fingerprint of its model, and says itself when the model has
// moved on (lib/refinementStudy). An opened level of it is its solve's result
// on its mesh, so it closes with the result.
//
// A run still computing the result works on the model as it was, so its answer
// would be outdated when it came: the run is marked, and workers/cancelRun
// ends it. A refinement study stops itself, by its fingerprint.

import type { ModelState } from "./modelStore";
import type { RunKind } from "./runSlice";
import type { TopOptSettings } from "../lib/solve/contracts.js";

function outdateRun(s: Pick<ModelState, "activeRun">, kind: RunKind): void {
  if (s.activeRun?.kind === kind) s.activeRun.outdated = true;
}

// A change only the static solve reads, such as its element order.
export function invalidateStaticResult(
  s: Pick<
    ModelState,
    "result" | "loadCaseResults" | "refinementLevelShown" | "activeRun"
  >,
): void {
  s.result = null;
  s.loadCaseResults = [];
  s.refinementLevelShown = null;
  outdateRun(s, "solve");
}

type DesignState = Pick<
  ModelState,
  | "densityResult"
  | "parkedDesign"
  | "activeRun"
  | "topOpt"
  | "fullPartCompliance"
  | "fullPartWanted"
  | "filledComplianceLimit"
>;

// A change of the model the optimization reads. A design set aside while the
// panel showed other settings (topOptSlice) was made on the old model too.
// So is the full part's compliance (KOF-629): a limit filled from it is
// cleared and, on minimum volume, solved for again.
export function invalidateDesign(s: DesignState): void {
  s.densityResult = null;
  s.parkedDesign = null;
  outdateRun(s, "optimize");
  s.fullPartCompliance = null;
  outdateRun(s, "fullPart");
  outdateRun(s, "loadPathCheck");
  const filled = s.filledComplianceLimit;
  s.filledComplianceLimit = null;
  if (filled === null || s.topOpt.complianceLimit !== filled) return;
  s.topOpt.complianceLimit = "";
  if (s.topOpt.objective === "min_volume") s.fullPartWanted = true;
}

// A change of the optimization's own settings, such as its volume fraction.
// The design they no longer describe is set aside rather than dropped, and
// comes back once the settings are again the ones it ran with (KOF-629): a
// look at another method or objective does not cost a finished run.
export function settingsChanged(
  s: Pick<ModelState, "densityResult" | "parkedDesign" | "activeRun">,
  sameRun: (run: TopOptSettings) => boolean,
): void {
  // A run going was started with the settings before this change: its answer
  // would land under settings it was not made with, also when they are set
  // back to a parked design's.
  outdateRun(s, "optimize");
  const design = s.densityResult ?? s.parkedDesign;
  if (design?.run !== undefined && sameRun(design.run)) {
    s.densityResult = design;
    s.parkedDesign = null;
    return;
  }
  // A design without its settings cannot be matched again.
  s.parkedDesign = design?.run === undefined ? null : design;
  s.densityResult = null;
}

// A change of the model both the static solve and the optimization read. A
// new mesh or geometry drops the element set a density was computed over
// (KOF-233), so a stale design does not read as complete.
export function invalidateResults(
  s: Pick<ModelState, "result" | "loadCaseResults" | "refinementLevelShown"> &
    DesignState,
): void {
  invalidateStaticResult(s);
  invalidateDesign(s);
}
