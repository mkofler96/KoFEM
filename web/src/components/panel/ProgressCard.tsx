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

// The engine as the card sees it. A failed engine fails the run, which then
// has no card.
function engineState(phase: EnginePhase, wasReady: boolean): EngineState {
  if (phase === "ready" || phase === "failed") return "ready";
  return wasReady ? "restarting" : "starting";
}

// How far the panel's mesh or solve has got (KOF-540): a bar per stage, named,
// with a percentage only while CG iterates. Shown from the start of a run to
// its end, where it says how long it took; a failed run leaves it to the
// panel's error. "Show logs" opens the run's log over the whole viewport.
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
  const view = progressView(progress, engineState(phase, wasReady));
  const [logsOpen, setLogsOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const text = useT(progressMessages);
  const meshText = useT(meshMessages);
  const solveText = useT(solveMessages);
  const statusText = useT(statusMessages);
  const intlTag = useIntlTag();

  if (view === null) return null;

  const stepNames = [
    text.stepSize,
    text.stepEdges,
    text.stepSurfaces,
    text.stepVolume,
  ];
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
    }
  };
  // Netgen's step names belong to its four-step volume pipeline; the 2D
  // mesh runs the first three.
  const detail =
    view.kind === "meshing"
      ? (stepNames[view.step - 1] ?? null)
      : view.kind === "iterating"
        ? text.residual(
            view.relativeResidual.toExponential(1),
            view.tolerance.toExponential(0),
          )
        : null;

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
        <span className={styles.progressDetail}>{detail}</span>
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

// Determinate only while CG counts; Netgen's step fills its quarter with
// motion; every other stage moves without a number.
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
