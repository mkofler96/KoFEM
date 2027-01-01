// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import { useEngineGate } from "../store/engineStore";
import type { RunKind } from "../store/runSlice";
import { tr, useT } from "../i18n/useLocale";
import { runMessages } from "../i18n/messages/run";

type RunText = (typeof runMessages)["en"];

const RUNNING: Record<RunKind, keyof RunText> = {
  geometry: "geometryRunning",
  mesh: "meshRunning",
  solve: "solveRunning",
  study: "studyRunning",
  optimize: "optimizeRunning",
  fullPart: "fullPartRunning",
  loadPathCheck: "loadPathCheckRunning",
};

/** What the worker is busy with, for code outside React; null when it is not. */
export function runningText(): string | null {
  const run = useModelStore.getState().activeRun;
  return run === null ? null : tr(runMessages)[RUNNING[run.kind]];
}

/**
 * Whether a button that starts a `kind` run in the solver worker has to wait:
 * for the run already there, or for an engine that failed to load.
 */
export function useRunGate(kind: RunKind): {
  blocked: boolean;
  /** Whether the run there is the button's own. */
  running: boolean;
  /** Why, for the button's tooltip. A run of its own the button shows itself. */
  reason: string | undefined;
} {
  const active = useModelStore((s) => s.activeRun);
  const engine = useEngineGate();
  const text = useT(runMessages);
  const running = active?.kind === kind;
  return {
    blocked: active !== null || engine.blocked,
    running,
    reason:
      active === null || running ? engine.reason : text[RUNNING[active.kind]],
  };
}
