// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useEffect } from "react";
import { create } from "zustand";
import { setLogCallback, setStageCallback } from "../workers/sharedWorker";
import type { StageProgress } from "../workers/solverTypes";
import {
  advanceProgress,
  failProgress,
  finishProgress,
  startProgress,
  type AnalysisProgress,
} from "../lib/analysisProgress";

// A worker log line with a monotonically increasing id, so log lists can use
// a stable React key even though the text itself may repeat.
export interface WorkerLogEntry {
  id: number;
  text: string;
}

// Log lines live in a store keyed by channel rather than in component state,
// so a panel's log survives unmounting: after a successful solve the app
// switches to Results, and switching back to the Solve tab must still show
// the solve log. Each channel keeps its own history — the mesh log and the
// solve log don't overwrite each other.
// Beside its lines, a channel holds the progress of the run it logs and
// whether the user unfolded its log (KOF-540); both survive the panel
// unmounting.
interface WorkerLogState {
  channels: Record<string, WorkerLogEntry[]>;
  progress: Record<string, AnalysisProgress | null>;
  logOpen: Record<string, boolean>;
  setLogOpen: (channel: string, open: boolean) => void;
  nextId: number;
  append: (channel: string, text: string) => void;
  clear: (channel: string) => void;
  setProgress: (
    channel: string,
    next: (current: AnalysisProgress | null) => AnalysisProgress | null,
  ) => void;
}

const useWorkerLogStore = create<WorkerLogState>((set) => ({
  channels: {},
  progress: {},
  logOpen: {},
  setLogOpen: (channel, open) =>
    set((s) => ({ logOpen: { ...s.logOpen, [channel]: open } })),
  nextId: 0,
  append: (channel, text) =>
    set((s) => ({
      channels: {
        ...s.channels,
        [channel]: [...(s.channels[channel] ?? []), { id: s.nextId, text }],
      },
      nextId: s.nextId + 1,
    })),
  clear: (channel) =>
    set((s) => ({ channels: { ...s.channels, [channel]: [] } })),
  setProgress: (channel, next) =>
    set((s) => {
      const current = s.progress[channel] ?? null;
      const updated = next(current);
      return updated === current
        ? s
        : { progress: { ...s.progress, [channel]: updated } };
    }),
}));

/**
 * Forget every log. Called when the model is replaced (new analysis, a loaded
 * file or example, a new CAD import): the old model's mesh and solve logs no
 * longer describe the current one, and a problem report must not carry them.
 */
export function clearWorkerLogs(): void {
  useWorkerLogStore.setState({ channels: {}, progress: {} });
}

/** Every log's lines, oldest first — what a problem report carries. */
export function workerLogLines(): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(useWorkerLogStore.getState().channels).map(
      ([channel, entries]) => [channel, entries.map((e) => e.text)],
    ),
  );
}

// Stable empty result for channels that have no lines yet — a fresh [] per
// selector call would change identity on every store update and re-render
// (or loop) subscribers.
const NO_LOGS: WorkerLogEntry[] = [];

// Collects the shared worker's log stream (WASM stdout/stderr plus the
// worker's own status lines) into the given channel for display in a log
// panel. PropertiesPanel mounts one step panel at a time, so the sharedWorker's
// single log-callback slot always belongs to whichever panel is active — the
// mesh log while meshing on the Geometry tab, the solver log while solving on
// the Solve tab, the optimizer log while optimizing on the Optimize tab.
//
// The worker's stages go to the same channel, where they move the run's
// progress on once the hook's owner has started one (startRun).
export function useWorkerLogs(channel: "mesh" | "solve" | "optimize") {
  const logs = useWorkerLogStore((s) => s.channels[channel] ?? NO_LOGS);
  const append = useWorkerLogStore((s) => s.append);
  const clear = useWorkerLogStore((s) => s.clear);
  const setProgress = useWorkerLogStore((s) => s.setProgress);

  useEffect(() => {
    setLogCallback((msg) => append(channel, msg));
    setStageCallback((stage: StageProgress) =>
      setProgress(channel, (current) => advanceProgress(current, stage)),
    );
    return () => {
      setLogCallback(null);
      setStageCallback(null);
    };
  }, [channel, append, setProgress]);

  const clearLogs = useCallback(() => clear(channel), [channel, clear]);
  // A run starts with an empty log and a card at its first stage; it ends
  // done or failed. One refused before it reached the worker has no card.
  const startRun = useCallback(() => {
    clear(channel);
    setProgress(channel, () => startProgress(performance.now()));
  }, [channel, clear, setProgress]);
  const finishRun = useCallback(
    () =>
      setProgress(channel, (current) =>
        finishProgress(current, performance.now()),
      ),
    [channel, setProgress],
  );
  const failRun = useCallback(
    () => setProgress(channel, failProgress),
    [channel, setProgress],
  );
  const dropRun = useCallback(
    () => setProgress(channel, () => null),
    [channel, setProgress],
  );

  return { logs, clearLogs, startRun, finishRun, failRun, dropRun };
}

// A channel's run progress, read only, for its progress card.
export function useRunProgress(
  channel: "mesh" | "solve",
): AnalysisProgress | null {
  return useWorkerLogStore((s) => s.progress[channel] ?? null);
}

// Whether the user unfolded a channel's log under its progress line.
export function useRunLogOpen(
  channel: "mesh" | "solve",
): [boolean, (open: boolean) => void] {
  const open = useWorkerLogStore((s) => s.logOpen[channel] === true);
  const setLogOpen = useWorkerLogStore((s) => s.setLogOpen);
  const set = useCallback(
    (next: boolean) => setLogOpen(channel, next),
    [channel, setLogOpen],
  );
  return [open, set];
}

// A channel's lines, read only: for a view that draws from a log (the
// optimization's convergence chart) without owning the worker's single
// log-callback slot, which stays with the open panel.
export function useWorkerLogLines(
  channel: "mesh" | "solve" | "optimize",
): WorkerLogEntry[] {
  return useWorkerLogStore((s) => s.channels[channel] ?? NO_LOGS);
}
