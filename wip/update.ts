// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What an open page does about the releases around it (KOF-395, KOF-614).
// Three can differ: the one the page runs, the one whose worker controls the
// page, and the one that is stored and waits to take over. Each is named by
// its entry script.

/**
 * What the app tells the user:
 *
 * - `ready`: a new release is stored and takes over on reload.
 * - `mismatch`: another tab activated another release, which a reload opens.
 */
export type UpdateState = "none" | "ready" | "mismatch";

/**
 * - `hand-over`: the page already runs the release that waits. Its worker
 *   can take over without a reload, so the user is not asked for one.
 * - `store`: the page's own worker has lost files; it stores them again.
 */
export type UpdateStep = UpdateState | "hand-over" | "store";

export interface PageReleases {
  page: string;
  /** Null on a page no worker controls. */
  controller: {
    entryScript: string;
    /** Whether its cache holds every file of the release. */
    stored: boolean;
  } | null;
  waiting: string | null;
}

/**
 * The step for a page among `releases`. It asks for a reload only where the
 * reload gives another page. A controlling worker whose cache is incomplete
 * answers page loads from the network, as it did this one: the page is then
 * the newer of the two, and reloading would bring the same page again.
 */
export function updateStep({
  page,
  controller,
  waiting,
}: PageReleases): UpdateStep {
  if (controller === null) return "none";
  if (waiting === page) return "hand-over";
  if (controller.entryScript !== page && controller.stored) return "mismatch";
  if (waiting !== null) return "ready";
  return controller.entryScript === page && !controller.stored
    ? "store"
    : "none";
}
