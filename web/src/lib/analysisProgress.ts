// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// How far a mesh or a solve has got, for the panel's progress card (KOF-540).
// The worker streams a StageProgress for each stage it enters: Netgen's step
// k of n, the start of a solve, the AMG preconditioner build, and CG's
// residual every few iterations. Only the CG iterations give a percentage:
// Netgen's steps and the preconditioner build are single calls that report
// nothing until they end, so the card names them and animates without a
// number. The engine restart after a mesh is the worker's engine status.
//
// Pure TypeScript, not Rust: it is the card's presentation of events the
// worker already has, run on the main thread for the UI only.

import type { StageProgress } from "../workers/solverTypes";

// The CG percentage: the relative residual on a log scale, from the start
// residual (1: ‖f − K·0‖ / ‖f‖) to the `tolerance` the solve stops at, as a
// whole number. A residual above the start (Gauss–Seidel's rises at first)
// counts as 0; 100 is shown only once the residual has reached the target,
// so a run one step short of converging shows 99, not a rounded 100.
export function cgPercent(relativeResidual: number, tolerance: number): number {
  if (!Number.isFinite(relativeResidual) || relativeResidual < 0)
    throw new Error(
      `The CG percentage needs a relative residual of 0 or more, got ${relativeResidual}`,
    );
  if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance >= 1)
    throw new Error(
      `The CG percentage needs a target residual between 0 and 1, got ${tolerance}`,
    );
  if (relativeResidual <= tolerance) return 100;
  const fraction = Math.log(relativeResidual) / Math.log(tolerance);
  return Math.min(99, Math.max(0, Math.floor(100 * fraction)));
}

// The engine prints "[netgen] <label> k/n: …" as it enters each step of its
// OCC pipeline (engine/cpp/mesh_netgen.cpp). The engine passes no finer
// progress out of Netgen, so the step is all a mesh can report.
const NETGEN_STEP = /^\[netgen\] \w+ (\d+)\/(\d+):/;

export function netgenStep(line: string): StageProgress | null {
  const match = NETGEN_STEP.exec(line);
  if (match === null) return null;
  return { stage: "meshing", step: Number(match[1]), steps: Number(match[2]) };
}

// A run the card follows: when it started, the last stage the worker named,
// and the best CG percentage of the current CG run, so the bar never moves
// back while Gauss–Seidel's residual rises.
export type AnalysisProgress =
  | {
      kind: "running";
      startedAt: number;
      stage: StageProgress | null;
      percent: number;
    }
  | { kind: "done"; seconds: number };

export function startProgress(now: number): AnalysisProgress {
  return { kind: "running", startedAt: now, stage: null, percent: 0 };
}

// A stage reaches only a run the card follows: the refinement study solves on
// the same log channel without one, and a late event must not reopen a run
// that has finished.
export function advanceProgress(
  state: AnalysisProgress | null,
  stage: StageProgress,
): AnalysisProgress | null {
  if (state === null || state.kind !== "running") return state;
  if (stage.stage !== "iterating") return { ...state, stage, percent: 0 };
  const percent = cgPercent(stage.relativeResidual, stage.tolerance);
  // A lower iteration count is the next CG run (the next Newton correction
  // of a large-deformation solve): it counts from its own start.
  const sameRun =
    state.stage?.stage === "iterating" &&
    state.stage.iteration < stage.iteration;
  return {
    ...state,
    stage,
    percent: sameRun ? Math.max(state.percent, percent) : percent,
  };
}

export function finishProgress(
  state: AnalysisProgress | null,
  now: number,
): AnalysisProgress | null {
  if (state === null || state.kind !== "running") return state;
  return { kind: "done", seconds: (now - state.startedAt) / 1000 };
}

// The engine as the card sees it: ready, loading for the first time on this
// page, or loading again after a mesh (sharedWorker.resetWorker).
export type EngineState = "ready" | "starting" | "restarting";

// What the card shows. "starting": running, before the worker named a stage.
// `percent` is null at the start residual, where there is nothing to count.
export type ProgressView =
  | { kind: "starting" }
  | { kind: "engine"; restart: boolean }
  | { kind: "meshing"; step: number; steps: number }
  | { kind: "assembling" }
  | { kind: "preconditioner" }
  | {
      kind: "iterating";
      iteration: number;
      percent: number | null;
      relativeResidual: number;
      tolerance: number;
    }
  | { kind: "done"; seconds: number };

export function progressView(
  state: AnalysisProgress | null,
  engine: EngineState,
): ProgressView | null {
  if (state === null) return null;
  if (state.kind === "done") return state;
  const { stage } = state;
  if (stage === null)
    // While the engine loads, the request waits in the worker's queue. Once
    // a stage has arrived the request runs; a load after that is the restart
    // a mesh triggers when it ends (sharedWorker.resetWorker), and belongs
    // to the next request.
    return engine === "ready"
      ? { kind: "starting" }
      : { kind: "engine", restart: engine === "restarting" };
  switch (stage.stage) {
    case "meshing":
      return { kind: "meshing", step: stage.step, steps: stage.steps };
    case "assembling":
    case "preconditioner":
      return { kind: stage.stage };
    case "iterating":
      return {
        kind: "iterating",
        iteration: stage.iteration,
        percent: state.percent === 0 ? null : state.percent,
        relativeResidual: stage.relativeResidual,
        tolerance: stage.tolerance,
      };
  }
}

// A solve's log, which may also carry where to report stages. The worker
// gives each solve such a log (withStageReport); the solve paths pass it down
// unchanged and report through it. A log without a sink — a script's, a
// test's, the rigid-body check's — has no card to tell, and takes no stages.
export type StageLog = ((line: string) => void) & {
  readonly reportStage?: (stage: StageProgress) => void;
};

export function withStageReport(
  log: (line: string) => void,
  report: (stage: StageProgress) => void,
): StageLog {
  return Object.assign((line: string) => log(line), { reportStage: report });
}

export function reportStage(log: StageLog, stage: StageProgress): void {
  log.reportStage?.(stage);
}
