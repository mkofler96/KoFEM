// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback } from "react";
import { create } from "zustand";
import type { StageProgress } from "../workers/solverTypes";
import {
  advanceProgress,
  failProgress,
  finishProgress,
  startProgress,
  type AnalysisProgress,
} from "../lib/analysisProgress";

// The log a worker request writes to (KOF-622). Each request names its own
// when it is sent (sharedWorker.sendToWorker), so a line reaches the log of
// the run that wrote it whichever panel is open, and keeps arriving while that
// run's panel is closed. "geometry" is the log of a CAD import or shape edit:
// no panel shows it, a problem report carries it.
export type LogChannel = "geometry" | "mesh" | "solve" | "optimize";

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

/** A worker line, into the log of the request that wrote it. */
export function appendWorkerLog(channel: LogChannel, text: string): void {
  useWorkerLogStore.getState().append(channel, text);
}

/** A stage the worker reached, for the progress card of its run. */
export function advanceWorkerRun(
  channel: LogChannel,
  stage: StageProgress,
): void {
  useWorkerLogStore
    .getState()
    .setProgress(channel, (current) => advanceProgress(current, stage));
}

/** A run starts with an empty log and a card at its first stage. */
export function startWorkerRun(channel: LogChannel): void {
  const { clear, setProgress } = useWorkerLogStore.getState();
  clear(channel);
  setProgress(channel, () => startProgress(performance.now()));
}

/** A channel's run progress, outside React. */
export function runProgress(channel: LogChannel): AnalysisProgress | null {
  return useWorkerLogStore.getState().progress[channel] ?? null;
}

// A panel's log and the run it follows. The lines arrive whether or not the
// panel is mounted (appendWorkerLog); a run ends done or failed, and one
// refused before it reached the worker has no card.
export function useWorkerLogs(channel: LogChannel) {
  const logs = useWorkerLogStore((s) => s.channels[channel] ?? NO_LOGS);
  const clear = useWorkerLogStore((s) => s.clear);
  const setProgress = useWorkerLogStore((s) => s.setProgress);

  const clearLogs = useCallback(() => clear(channel), [channel, clear]);
  const startRun = useCallback(() => startWorkerRun(channel), [channel]);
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
// optimization's convergence chart).
export function useWorkerLogLines(channel: LogChannel): WorkerLogEntry[] {
  return useWorkerLogStore((s) => s.channels[channel] ?? NO_LOGS);
}
