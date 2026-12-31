// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each worker log line goes to the log of the run that wrote it (KOF-622),
// not to whichever panel is open: the optimizer's iterations reach the
// optimizer log while the Geometry tab shows the mesh log, and they keep
// arriving after the user left the Optimize panel.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FakeWorker, liveWorker, request } from "../support/fake-worker.ts";

describe("worker log routing", () => {
  const scope = globalThis as { Worker?: unknown };
  const previousWorker = scope.Worker;
  beforeAll(() => {
    scope.Worker = FakeWorker;
  });
  afterAll(() => {
    scope.Worker = previousWorker;
  });

  test("an optimizer line reaches the optimizer log, not the mesh log", async () => {
    const { sendToWorker, resetWorker } =
      await import("../../src/workers/sharedWorker.ts");
    const { clearWorkerLogs, workerLogLines } =
      await import("../../src/hooks/useWorkerLogs.ts");
    resetWorker();
    clearWorkerLogs();
    const task = sendToWorker("topopt", {}, "optimize");
    const { id } = request("topopt");
    liveWorker().reply({ id, log: "it 31: compliance 1.2e+3" });
    liveWorker().reply({ id, ok: true });
    await task;
    expect(workerLogLines()).toEqual({
      optimize: ["it 31: compliance 1.2e+3"],
    });
  });

  test("a mesh line and a solve line keep to their own logs", async () => {
    const { sendToWorker, resetWorker } =
      await import("../../src/workers/sharedWorker.ts");
    const { clearWorkerLogs, workerLogLines } =
      await import("../../src/hooks/useWorkerLogs.ts");
    resetWorker();
    clearWorkerLogs();
    const mesh = sendToWorker("volume_mesh", {}, "mesh");
    const meshId = request("volume_mesh").id;
    liveWorker().reply({ id: meshId, log: "Volume mesh complete" });
    liveWorker().reply({ id: meshId, ok: true });
    await mesh;
    const solve = sendToWorker("solve", {}, "solve");
    const solveId = request("solve").id;
    liveWorker().reply({ id: solveId, log: "Solve complete" });
    liveWorker().reply({ id: solveId, ok: true });
    await solve;
    expect(workerLogLines()).toEqual({
      mesh: ["Volume mesh complete"],
      solve: ["Solve complete"],
    });
  });

  test("a run's stage moves its own progress card", async () => {
    const { sendToWorker, resetWorker } =
      await import("../../src/workers/sharedWorker.ts");
    const { clearWorkerLogs, runProgress, startWorkerRun } =
      await import("../../src/hooks/useWorkerLogs.ts");
    resetWorker();
    clearWorkerLogs();
    startWorkerRun("solve");
    const solve = sendToWorker("solve", {}, "solve");
    const { id } = request("solve");
    liveWorker().reply({ id, stageProgress: { stage: "assembling" } });
    liveWorker().reply({ id, ok: true });
    await solve;
    expect(runProgress("solve")).toMatchObject({
      kind: "running",
      stage: { stage: "assembling" },
    });
    expect(runProgress("mesh")).toBeNull();
  });

  test("a line of a request the page gave up on is kept out of every log", async () => {
    const { sendToWorker, resetWorker } =
      await import("../../src/workers/sharedWorker.ts");
    const { clearWorkerLogs, workerLogLines } =
      await import("../../src/hooks/useWorkerLogs.ts");
    resetWorker();
    clearWorkerLogs();
    const old = liveWorker();
    const mesh = sendToWorker("volume_mesh", {}, "mesh").catch(() => null);
    const { id } = request("volume_mesh");
    resetWorker();
    await mesh;
    old.reply({ id, log: "late line" });
    expect(workerLogLines()).toEqual({});
  });
});
