// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Unit tests for src/lib/analysisProgress.ts (KOF-540): the progress card
// names each stage of a mesh or solve, and shows a percentage only while CG
// iterates, from the relative residual on a log scale against the target.
// The browser path is covered by tests/analysis-progress.spec.ts.

import { describe, expect, test } from "bun:test";
import {
  advanceProgress,
  cgPercent,
  failProgress,
  finishProgress,
  netgenStep,
  progressView,
  reportStage,
  startProgress,
  withStageReport,
  type AnalysisProgress,
  type EngineState,
  type ProgressView,
} from "../../src/lib/analysisProgress";
import type { StageProgress } from "../../src/workers/solverTypes";

describe("cgPercent: the residual on a log scale against the target", () => {
  const target = 1e-6;

  test("is 0 at the start residual and 100 at the target", () => {
    expect(cgPercent(1, target)).toBe(0);
    expect(cgPercent(target, target)).toBe(100);
  });

  test("counts decades: 1e-3 of 1e-6 is half way", () => {
    expect(cgPercent(1e-3, target)).toBe(50);
    expect(cgPercent(1e-5, 1e-10)).toBe(50);
  });

  test("is monotone: a smaller residual never shows less", () => {
    let previous = -1;
    for (let exponent = 1; exponent >= -8; exponent -= 0.01) {
      const percent = cgPercent(10 ** exponent, target);
      expect(percent).toBeGreaterThanOrEqual(previous);
      previous = percent;
    }
  });

  test("is clamped to 0–100", () => {
    // Gauss–Seidel's residual rises above the start for a while.
    expect(cgPercent(40, target)).toBe(0);
    expect(cgPercent(1e-9, target)).toBe(100);
    expect(cgPercent(0, target)).toBe(100);
  });

  test("shows 100 only at convergence", () => {
    // 0.9999 of the way would round to 100; it is not converged yet.
    expect(cgPercent(target * 1.001, target)).toBe(99);
    for (let exponent = 0; exponent > -6; exponent -= 0.001)
      expect(cgPercent(10 ** exponent, target)).toBeLessThan(100);
  });

  test("refuses a residual or target that is not a number it can place", () => {
    expect(() => cgPercent(Number.NaN, target)).toThrow(/residual/);
    expect(() => cgPercent(-1, target)).toThrow(/residual/);
    expect(() => cgPercent(1e-3, 0)).toThrow(/target/);
    expect(() => cgPercent(1e-3, 1)).toThrow(/target/);
  });
});

describe("netgenStep: the engine's step lines", () => {
  test("reads step k of n", () => {
    expect(
      netgenStep("[netgen] step 3/4: meshing surfaces (optsteps_2d=3)"),
    ).toEqual({ stage: "meshing", step: 3, steps: 4 });
    expect(
      netgenStep("[netgen] step 4/4: Delaunay volume fill with overlap"),
    ).toEqual({ stage: "meshing", step: 4, steps: 4 });
  });

  test("ignores every other line", () => {
    expect(netgenStep("[netgen] 2 bodies in volume mesh")).toBeNull();
    expect(netgenStep("Volume mesh complete: 10 nodes")).toBeNull();
  });
});

// The card's views, in order, for a run fed `events`; a view is recorded
// only when it changes.
function viewsOf(
  events: (
    StageProgress | "engine-restart" | "engine-up" | "done" | "failed"
  )[],
): ProgressView[] {
  let state: AnalysisProgress | null = startProgress(0);
  let engine: EngineState = "ready";
  const views: ProgressView[] = [];
  const record = () => {
    const view = progressView(state, engine, false);
    if (view === null) throw new Error("A started run has a view");
    if (JSON.stringify(views.at(-1)) !== JSON.stringify(view)) views.push(view);
  };
  record();
  for (const event of events) {
    if (event === "engine-restart") engine = "restarting";
    else if (event === "engine-up") engine = "ready";
    else if (event === "done") state = finishProgress(state, 12_340);
    else if (event === "failed") state = failProgress(state);
    else state = advanceProgress(state, event);
    record();
  }
  return views;
}

const iterating = (iteration: number, relativeResidual: number) =>
  ({
    stage: "iterating",
    iteration,
    relativeResidual,
    tolerance: 1e-6,
  }) as const;

describe("the stage sequence", () => {
  test("a mesh names Netgen's steps in order", () => {
    expect(
      viewsOf([
        { stage: "meshing", step: 1, steps: 4 },
        { stage: "meshing", step: 2, steps: 4 },
        { stage: "meshing", step: 3, steps: 4 },
        { stage: "meshing", step: 4, steps: 4 },
        "done",
      ]),
    ).toEqual([
      { kind: "starting" },
      { kind: "meshing", step: 1, steps: 4 },
      { kind: "meshing", step: 2, steps: 4 },
      { kind: "meshing", step: 3, steps: 4 },
      { kind: "meshing", step: 4, steps: 4 },
      { kind: "done", seconds: 12.34 },
    ]);
  });

  test("a solve restarts the engine, builds the preconditioner, then counts", () => {
    expect(
      viewsOf([
        "engine-restart",
        "engine-up",
        { stage: "assembling" },
        { stage: "preconditioner" },
        iterating(10, 1),
        iterating(20, 1e-3),
        iterating(30, 1e-5),
        "done",
      ]),
    ).toEqual([
      { kind: "starting" },
      { kind: "engine", restart: true },
      { kind: "starting" },
      { kind: "assembling" },
      { kind: "preconditioner" },
      // Nothing to count yet at the start residual: no number.
      {
        kind: "iterating",
        iteration: 10,
        percent: null,
        relativeResidual: 1,
        tolerance: 1e-6,
      },
      {
        kind: "iterating",
        iteration: 20,
        percent: 50,
        relativeResidual: 1e-3,
        tolerance: 1e-6,
      },
      {
        kind: "iterating",
        iteration: 30,
        percent: 83,
        relativeResidual: 1e-5,
        tolerance: 1e-6,
      },
      { kind: "done", seconds: 12.34 },
    ]);
  });

  test("a restart after the run's stages began belongs to the next request", () => {
    // The mesh resets the worker once Netgen returns, before the mesh is
    // applied: the mesh card stays on its last step.
    expect(
      viewsOf([
        { stage: "meshing", step: 4, steps: 4 },
        "engine-restart",
        "done",
      ]),
    ).toEqual([
      { kind: "starting" },
      { kind: "meshing", step: 4, steps: 4 },
      { kind: "done", seconds: 12.34 },
    ]);
  });

  test("a failed run keeps the line, as failed, so its log stays in reach", () => {
    expect(
      viewsOf([{ stage: "assembling" }, "failed", { stage: "preconditioner" }]),
    ).toEqual([
      { kind: "starting" },
      { kind: "assembling" },
      { kind: "failed" },
    ]);
    expect(failProgress(null)).toBeNull();
  });

  test("a run whose engine failed reads as failed", () => {
    const running = advanceProgress(startProgress(0), { stage: "assembling" });
    expect(progressView(running, "failed", false)).toEqual({ kind: "failed" });
    expect(progressView(startProgress(0), "failed", false)).toEqual({
      kind: "failed",
    });
  });

  test("the bar does not go back while the residual rises", () => {
    const views = viewsOf([iterating(10, 1e-3), iterating(20, 1e-1)]);
    expect(views.at(-1)).toMatchObject({ iteration: 20, percent: 50 });
  });

  test("a new CG run (the next Newton correction) counts from its own start", () => {
    const views = viewsOf([iterating(30, 1e-5), iterating(10, 1e-2)]);
    expect(views.at(-1)).toMatchObject({ iteration: 10, percent: 33 });
  });

  test("the percentage is shown only while iterating", () => {
    const views = viewsOf([
      { stage: "meshing", step: 2, steps: 4 },
      "engine-restart",
      "engine-up",
      { stage: "assembling" },
      { stage: "preconditioner" },
      iterating(10, 1e-2),
      "done",
    ]);
    for (const view of views)
      if (view.kind !== "iterating") expect("percent" in view).toBe(false);
  });

  test("events reach no run that was not started, or has finished", () => {
    // The refinement study solves on the same log channel without a card.
    expect(advanceProgress(null, { stage: "assembling" })).toBeNull();
    const done = finishProgress(startProgress(0), 1000);
    expect(advanceProgress(done, { stage: "assembling" })).toEqual(done);
    expect(progressView(null, "ready", false)).toBeNull();
  });

  test("a finished run's line goes with the result it computed", () => {
    const done = finishProgress(startProgress(0), 4200);
    expect(progressView(done, "ready", false)).toEqual({
      kind: "done",
      seconds: 4.2,
    });
    expect(progressView(done, "ready", true)).toBeNull();
    // A failure computed nothing: its line stays, with its log.
    expect(progressView(failProgress(startProgress(0)), "ready", true)).toEqual(
      { kind: "failed" },
    );
  });

  test("the engine's first load is a start, not a restart", () => {
    expect(progressView(startProgress(0), "starting", false)).toEqual({
      kind: "engine",
      restart: false,
    });
  });
});

describe("withStageReport: the solve's log carries the stage sink", () => {
  test("a stage reported on a log with a sink reaches it; lines still log", () => {
    const lines: string[] = [];
    const stages: StageProgress[] = [];
    const log = withStageReport(
      (line) => lines.push(line),
      (stage) => stages.push(stage),
    );
    log("Building the AMG preconditioner…");
    reportStage(log, { stage: "preconditioner" });
    expect(lines).toEqual(["Building the AMG preconditioner…"]);
    expect(stages).toEqual([{ stage: "preconditioner" }]);
  });

  test("a plain log (a script, the rigid-body check) takes no stages", () => {
    const lines: string[] = [];
    reportStage((line: string) => lines.push(line), { stage: "assembling" });
    expect(lines).toEqual([]);
  });
});
