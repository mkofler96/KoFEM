// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useRef, useState } from "react";
import { useRunProgress, type WorkerLogEntry } from "../../hooks/useWorkerLogs";
import {
  progressView,
  type EngineState,
  type ProgressView,
} from "../../lib/analysisProgress";
import { useEngineStatus, type EnginePhase } from "../../store/engineStore";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { progressMessages } from "../../i18n/messages/progress";
import { meshMessages } from "../../i18n/messages/mesh";
import { solveMessages } from "../../i18n/messages/solve";
import { statusMessages } from "../../i18n/messages/shell";
import { LogOverlay } from "./LogOverlay";
import styles from "./Panel.module.css";

// Null for a failed engine: the run fails with it, and the panel says why.
function engineState(
  phase: EnginePhase,
  wasReady: boolean,
): EngineState | null {
  if (phase === "failed") return null;
  if (phase === "ready") return "ready";
  return wasReady ? "restarting" : "starting";
}

// KOF-540.
export function ProgressCard({
  channel,
  logs,
}: {
  channel: "mesh" | "solve";
  logs: WorkerLogEntry[];
}) {
  const progress = useRunProgress(channel);
  const phase = useEngineStatus((s) => s.phase);
  const wasReady = useEngineStatus((s) => s.wasReady);
  const engine = engineState(phase, wasReady);
  const view = engine === null ? null : progressView(progress, engine);
  const [logsOpen, setLogsOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const text = useT(progressMessages);
  const meshText = useT(meshMessages);
  const solveText = useT(solveMessages);
  const statusText = useT(statusMessages);
  const intlTag = useIntlTag();

  if (view === null) return null;

  const title = (v: ProgressView): string => {
    switch (v.kind) {
      case "starting":
        return channel === "mesh" ? meshText.meshing : solveText.solving;
      case "engine":
        return v.restart ? text.engineRestarting : statusText.engineStarting;
      case "meshing":
        return text.meshingStep(v.step, v.steps);
      case "assembling":
        return text.solvingAssembling;
      case "preconditioner":
        return text.solvingPreconditioner;
      case "iterating":
        return v.percent === null
          ? text.solvingIteration(v.iteration)
          : text.solvingPercent(v.percent, v.iteration);
      case "done":
        return text.done(
          v.seconds.toLocaleString(intlTag, {
            minimumFractionDigits: 1,
            maximumFractionDigits: 1,
          }),
        );
      default: {
        const unknown: never = v;
        throw new Error(`Unknown progress view ${JSON.stringify(unknown)}`);
      }
    }
  };

  return (
    <div
      className={styles.progressCard}
      data-testid="analysis-progress"
      data-stage={view.kind}
      data-percent={
        view.kind === "iterating" && view.percent !== null
          ? view.percent
          : undefined
      }
    >
      <div
        className={`${styles.progressTitle} ${view.kind === "done" ? styles.progressTitleDone : ""}`}
        data-testid="progress-title"
        role="status"
      >
        {title(view)}
      </div>
      {view.kind !== "done" && <ProgressBar view={view} />}
      <div className={styles.progressFooter}>
        <button
          ref={opener}
          type="button"
          className={styles.progressLogsLink}
          onClick={() => setLogsOpen(true)}
        >
          {text.showLogs}
        </button>
      </div>
      {logsOpen && (
        <LogOverlay
          logs={logs}
          onClose={() => {
            setLogsOpen(false);
            opener.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function ProgressBar({ view }: { view: ProgressView }) {
  if (view.kind === "iterating" && view.percent !== null)
    return (
      <div className={styles.progressTrack}>
        <div
          className={styles.progressFill}
          style={{ width: `${view.percent}%` }}
        />
      </div>
    );
  if (view.kind === "meshing") {
    const done = (view.step - 1) / view.steps;
    const share = 1 / view.steps;
    return (
      <div className={styles.progressTrack}>
        <div
          className={styles.progressFill}
          style={{ width: `${100 * done}%` }}
        />
        <div
          className={`${styles.progressFill} ${styles.progressMoving}`}
          style={{ left: `${100 * done}%`, width: `${100 * share}%` }}
        />
      </div>
    );
  }
  return (
    <div className={styles.progressTrack}>
      <div
        className={`${styles.progressFill} ${styles.progressMoving}`}
        style={{ width: "100%" }}
      />
    </div>
  );
}
