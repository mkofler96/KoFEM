// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * - `ready`: a new release is stored and takes over on reload.
 * - `mismatch`: another tab activated another release, which a reload opens.
 */
export type UpdateState = "none" | "ready" | "mismatch";

export type UpdateStep = UpdateState | "hand-over";

/** Each release is named by its entry script. */
export interface PageReleases {
  page: string;
  controller: { entryScript: string; stored: boolean } | null;
  waiting: string | null;
}

// A reload is asked for only when it would load a different page; a worker
// with an incomplete cache serves the page from the network, so a reload
// would bring the same page again.
export function updateStep({
  page,
  controller,
  waiting,
}: PageReleases): UpdateStep {
  if (controller === null) return "none";
  if (waiting === page) return "hand-over";
  if (controller.entryScript !== page && controller.stored) return "mismatch";
  return waiting === null ? "none" : "ready";
}
