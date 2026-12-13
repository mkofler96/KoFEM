// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the solver worker is busy with (KOF-617). There is one worker and it
// does one thing at a time, so there is one run: whatever starts work there
// begins a run first, and a button that would start another asks for this one
// (hooks/useRunGate).

import type { ModelState, SliceCreator } from "./modelStore";

// "geometry" reads a CAD file or edits the shape (split, Boolean, repair);
// "study" is the mesh refinement study with the meshes and solves of its levels.
export type RunKind = "geometry" | "mesh" | "solve" | "study" | "optimize";

export interface RunSlice {
  activeRun: { id: number; kind: RunKind } | null;
  // Read by ResultsPanel; follows activeRun, written only by setActiveRun.
  isOptimizing: boolean;
  beginRun(kind: RunKind): number | null;
  // Nothing happens when `id` was ended before: a cancelled run's promise
  // settles after the next run may have begun.
  endRun(id: number): void;
  runIsActive(id: number): boolean;
}

/** A store selector: whether a `kind` run is going. */
export const selectRunning =
  (kind: RunKind) =>
  (s: Pick<RunSlice, "activeRun">): boolean =>
    s.activeRun?.kind === kind;

export function setActiveRun(s: ModelState, run: RunSlice["activeRun"]): void {
  s.activeRun = run;
  s.isOptimizing = run?.kind === "optimize";
}

let lastRunId = 0;

export const createRunSlice: SliceCreator<RunSlice> = (set, get) => ({
  activeRun: null,
  isOptimizing: false,

  beginRun: (kind) => {
    if (get().activeRun !== null) return null;
    const id = ++lastRunId;
    set((s) => setActiveRun(s, { id, kind }));
    return id;
  },
  endRun: (id) => {
    if (get().runIsActive(id)) set((s) => setActiveRun(s, null));
  },
  runIsActive: (id) => get().activeRun?.id === id,
});
