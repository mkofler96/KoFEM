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
  // The run by the part of the app that shows it. They follow activeRun and
  // are written with it, never on their own.
  isRunning: boolean;
  isMeshing: boolean;
  isOptimizing: boolean;

  // The new run's id, or null while another one is going.
  beginRun(kind: RunKind): number | null;
  // Nothing happens when `id` was ended before: a cancelled run's promise
  // settles after the next run may have begun.
  endRun(id: number): void;
  // False once the run was cancelled or its model replaced. What it still
  // returns is then nobody's: check before storing it.
  runIsActive(id: number): boolean;
}

export function setActiveRun(s: ModelState, run: RunSlice["activeRun"]): void {
  const kind = run === null ? null : run.kind;
  s.activeRun = run;
  s.isMeshing = kind === "mesh";
  s.isOptimizing = kind === "optimize";
  s.isRunning = kind === "geometry" || kind === "solve" || kind === "study";
}

let lastRunId = 0;

export const createRunSlice: SliceCreator<RunSlice> = (set, get) => ({
  activeRun: null,
  isRunning: false,
  isMeshing: false,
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
