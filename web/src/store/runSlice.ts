// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the solver worker is busy with (KOF-617). There is one worker and it
// does one thing at a time, so there is one run: whatever starts work there
// begins a run first, and a button that would start another asks for this one
// (hooks/useRunGate).

import type { SliceCreator } from "./modelStore";

// "geometry" reads a CAD file or edits the shape (split, Boolean, repair);
// "study" is the mesh refinement study with the meshes and solves of its levels.
export type RunKind = "geometry" | "mesh" | "solve" | "study" | "optimize";

// How a run ended: on its own, or by the user's Cancel (workers/cancelRun).
export type RunEnd = "finished" | "cancelled";

export interface RunSlice {
  // `outdated`: the model it works on has changed, so what it computes is no
  // longer wanted (store/invalidateResults), and workers/cancelRun ends it.
  activeRun: { id: number; kind: RunKind; outdated?: true } | null;
  beginRun(kind: RunKind): number | null;
  // The last run that ended, and how. A run New analysis took away has none.
  lastRunEnd: { id: number; how: RunEnd } | null;
  // Nothing happens when `id` was ended before: a cancelled run's promise
  // settles after the next run may have begun.
  endRun(id: number, how: RunEnd): void;
  runIsActive(id: number): boolean;
  // How run `id` ended, for the code still awaiting it; null while it runs
  // or when it is not the last run that ended.
  runEnd(id: number): RunEnd | null;
}

/** A store selector: whether a `kind` run is going. */
export const selectRunning =
  (kind: RunKind) =>
  (s: Pick<RunSlice, "activeRun">): boolean =>
    s.activeRun?.kind === kind;

let lastRunId = 0;

export const createRunSlice: SliceCreator<RunSlice> = (set, get) => ({
  activeRun: null,
  lastRunEnd: null,

  beginRun: (kind) => {
    if (get().activeRun !== null) return null;
    const id = ++lastRunId;
    set({ activeRun: { id, kind } });
    return id;
  },
  endRun: (id, how) => {
    if (get().runIsActive(id))
      set({ activeRun: null, lastRunEnd: { id, how } });
  },
  runIsActive: (id) => get().activeRun?.id === id,
  runEnd: (id) => {
    const last = get().lastRunEnd;
    return last !== null && last.id === id ? last.how : null;
  },
});
