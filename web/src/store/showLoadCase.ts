// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { requireCase } from "../lib/loadCases";
import { rebuildShownLoads } from "./boundaryRebuild";
import { invalidateStaticResult } from "./invalidateResults";
import type { ModelState } from "./modelStore";

/** Show case `id`: its loads, and its result if the model is solved. */
export function showLoadCase(s: ModelState, id: number): void {
  requireCase(s, id);
  if (s.activeLoadCaseId === id) return;
  // A refinement level on show is the solve of one case, on its own mesh.
  if (s.refinementLevelShown !== null) invalidateStaticResult(s);
  s.activeLoadCaseId = id;
  rebuildShownLoads(s);
  const solved = s.loadCaseResults.find((r) => r.loadCaseId === id);
  s.result = solved === undefined ? null : solved.result;
}
