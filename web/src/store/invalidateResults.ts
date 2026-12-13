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

import type { ModelState } from "./modelStore";

// A change only the static solve reads, such as its element order.
export function invalidateStaticResult(
  s: Pick<ModelState, "result" | "refinementLevelShown">,
): void {
  s.result = null;
  s.refinementLevelShown = null;
}

// A change of the model both the static solve and the optimization read. A
// new mesh or geometry drops the element set a density was computed over
// (KOF-233), so a stale design does not read as complete.
export function invalidateResults(
  s: Pick<ModelState, "result" | "refinementLevelShown" | "densityResult">,
): void {
  invalidateStaticResult(s);
  s.densityResult = null;
}
