// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import {
  useRunLogOpen,
  useRunProgress,
  type WorkerLogEntry,
} from "../../hooks/useWorkerLogs";
import {
  progressView,
  type EngineState,
  type ProgressView,
} from "../../lib/analysisProgress";
import { useEngineStatus, type EnginePhase } from "../../store/engineStore";
import { useModelStore } from "../../store/modelStore";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { progressMessages } from "../../i18n/messages/progress";
import { meshMessages } from "../../i18n/messages/mesh";
import { solveMessages } from "../../i18n/messages/solve";
import { statusMessages } from "../../i18n/messages/shell";
import styles from "./Panel.module.css";

function engineState(phase: EnginePhase, wasReady: boolean): EngineState {
  if (phase === "ready" || phase === "failed") return phase;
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
  // A finished mesh or solve is "done" while what it made is still there.
  const resultCleared = useModelStore((s) =>
    channel === "mesh" ? s.nodes.length === 0 : s.result === null,
  );
  const view = progressView(
    progress,
    engineState(phase, wasReady),
    resultCleared,
  );
  const [logOpen, setLogOpen] = useRunLogOpen(channel);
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
      case "failed":
        return text.failed;
      default: {
        const unknown: never = v;
        throw new Error(`Unknown progress view ${JSON.stringify(unknown)}`);
      }
    }
  };
  const ended = view.kind === "done" || view.kind === "failed";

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
      <div className={styles.progressLine}>
        <span
          className={`${styles.progressTitle} ${view.kind === "done" ? styles.progressTitleDone : ""}`}
          data-testid="progress-title"
          role="status"
        >
          {title(view)}
        </span>
        <button
          type="button"
          className={styles.progressLogToggle}
          aria-expanded={logOpen}
          onClick={() => setLogOpen(!logOpen)}
        >
          {logOpen ? text.hideLog : text.showLog}
        </button>
      </div>
      {!ended && <ProgressBar view={view} />}
      {logOpen && <RunLog logs={logs} />}
    </div>
  );
}

function RunLog({ logs }: { logs: WorkerLogEntry[] }) {
  const text = useT(meshMessages);
  const ref = useRef<HTMLDivElement | null>(null);
  // Its own scroll only: the panel around it must not move.
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);
  return (
    <div ref={ref} className={styles.progressLog} data-testid="progress-log">
      {logs.length === 0 ? (
        <div className={styles.logEmpty}>{text.waiting}</div>
      ) : (
        logs.map((entry) => <div key={entry.id}>{entry.text}</div>)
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
    return (
      <div className={styles.progressTrack}>
        <div
          className={styles.progressFill}
          style={{ width: `${100 * done}%` }}
        />
        <div
          className={styles.progressMoving}
          data-testid="progress-moving"
          style={{ left: `${100 * done}%`, width: `${100 / view.steps}%` }}
        />
      </div>
    );
  }
  return (
    <div className={styles.progressTrack}>
      <div
        className={styles.progressMoving}
        data-testid="progress-moving"
        style={{ width: "100%" }}
      />
    </div>
  );
}
