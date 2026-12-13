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

function outdateRun(s: Pick<ModelState, "activeRun">, kind: RunKind): void {
  if (s.activeRun?.kind === kind) s.activeRun.outdated = true;
}

// A change only the static solve reads, such as its element order.
export function invalidateStaticResult(
  s: Pick<ModelState, "result" | "refinementLevelShown" | "activeRun">,
): void {
  s.result = null;
  s.refinementLevelShown = null;
  outdateRun(s, "solve");
}

// A change only the optimization reads, such as its volume fraction.
export function invalidateDesign(
  s: Pick<ModelState, "densityResult" | "activeRun">,
): void {
  s.densityResult = null;
  outdateRun(s, "optimize");
}

// A change of the model both the static solve and the optimization read. A
// new mesh or geometry drops the element set a density was computed over
// (KOF-233), so a stale design does not read as complete.
export function invalidateResults(
  s: Pick<
    ModelState,
    "result" | "refinementLevelShown" | "densityResult" | "activeRun"
  >,
): void {
  invalidateStaticResult(s);
  invalidateDesign(s);
}
