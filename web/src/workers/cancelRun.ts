// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import type { RunKind } from "../store/runSlice";
import { resetWorker } from "./sharedWorker";

/**
 * Stop the `kind` run going on in the solver worker. A mesh or an optimization
 * is one blocking WebAssembly call, so the worker is ended with it. The run is
 * over first: what its promise still brings finds it inactive and is dropped.
 */
export function cancelRun(kind: RunKind): void {
  const { activeRun, endRun } = useModelStore.getState();
  if (activeRun === null || activeRun.kind !== kind) return;
  endRun(activeRun.id, "cancelled");
  resetWorker();
}

/**
 * Stop a run as soon as a change of the model outdates its answer
 * (store/invalidateResults), so the worker is free for the new model.
 */
export function cancelOutdatedRuns(): () => void {
  return useModelStore.subscribe(({ activeRun }) => {
    if (activeRun?.outdated) cancelRun(activeRun.kind);
  });
}
