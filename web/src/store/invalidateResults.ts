// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What was computed from the model stands only until the model changes. Every
// setter that changes something a solve reads (the mesh, the groups, a
// material in use, a body's type) calls this, so a new kind of result is
// cleared everywhere by clearing it here.
//
// The mesh refinement study is not cleared: it is a record of solves that
// carries the fingerprint of its model, and says itself when the model has
// moved on (lib/refinementStudy).

import type { ModelState } from "./modelStore";

export function invalidateResults(
  s: Pick<ModelState, "result" | "densityResult">,
): void {
  s.result = null;
  s.densityResult = null;
}
