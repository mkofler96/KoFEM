// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A failed worker task says which step failed (KOF-311): the worker wraps a
// step's error with inStage, reports the step next to the message, and the
// page rejects with a WorkerTaskError carrying it, so analytics can name the
// step even when the message itself matches no category.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  inStage,
  inStageAsync,
  inLoadCase,
  splitLoadCase,
  splitStage,
  WorkerTaskError,
} from "../../src/lib/workerError.ts";

import { FakeWorker, liveWorker, request } from "../support/fake-worker.ts";

describe("inStage and splitStage (worker side)", () => {
  // KOF-685: one solve goes through several load cases.
  test("a failure of one load case keeps its step, its case and its error", async () => {
    const original = new Error("PCG breakdown: p'Ap = 0");
    const caught = await inStageAsync("solving", () =>
      inLoadCase(2, () => {
        throw original;
      }),
    ).catch((err: unknown) => err);
    const { stage, error } = splitStage(caught);
    expect(stage).toBe("solving");
    expect(splitLoadCase(error)).toEqual({ loadCase: 2, error: original });
    expect(splitLoadCase(original)).toEqual({
      loadCase: null,
      error: original,
    });
  });

  test("a step that succeeds returns its value", () => {
    expect(inStage("meshing", () => 42)).toBe(42);
  });

  test("a failed step keeps the original error and names the step", () => {
    const original = new RangeError("Ng_OCC_GenerateEdgeMesh failed (code 1)");
    let caught: unknown;
    try {
      inStage("meshing", () => {
        throw original;
      });
    } catch (err) {
      caught = err;
    }
    expect(splitStage(caught)).toEqual({ stage: "meshing", error: original });
  });

  // Emscripten throws a C++ exception as a bare pointer; describeError must
  // still receive the number to decode it.
  test("a thrown non-Error survives the wrap unchanged", () => {
    let caught: unknown;
    try {
      inStage("geometry_reload", () => {
        throw 1234;
      });
    } catch (err) {
      caught = err;
    }
    expect(splitStage(caught)).toEqual({
      stage: "geometry_reload",
      error: 1234,
    });
  });

  // A solve runs asynchronously (it can pause at the CG prompt), so its step
  // must tag a rejection as well as a throw (KOF-418).
  test("an asynchronous step that rejects names the step", async () => {
    const original = new Error("PCG breakdown: p'Ap = 0");
    let caught: unknown;
    try {
      await inStageAsync("solving", () => Promise.reject(original));
    } catch (err) {
      caught = err;
    }
    expect(splitStage(caught)).toEqual({ stage: "solving", error: original });
  });

  test("an asynchronous step that succeeds returns its value", async () => {
    expect(await inStageAsync("solving", () => Promise.resolve(7))).toBe(7);
  });

  test("an error outside any step has no step", () => {
    const err = new Error("The engine is not loaded yet");
    expect(splitStage(err)).toEqual({ stage: null, error: err });
  });
});

describe("sendToWorker (page side)", () => {
  const scope = globalThis as { Worker?: unknown };
  const previousWorker = scope.Worker;
  beforeAll(() => {
    scope.Worker = FakeWorker;
  });
  afterAll(() => {
    scope.Worker = previousWorker;
  });

  async function failedTask(answer: Record<string, unknown>) {
    const { resetWorker, sendToWorker } =
      await import("../../src/workers/sharedWorker.ts");
    resetWorker();
    const task = sendToWorker("volume_mesh", {}, "mesh");
    const { id } = request("volume_mesh");
    liveWorker().reply({ id, ok: false, ...answer });
    return task.then(
      () => {
        throw new Error(
          "the task resolved although the worker reported a failure",
        );
      },
      (err: unknown) => err,
    );
  }

  test("the step the worker reports reaches the rejection", async () => {
    const err = await failedTask({
      error: "Standard_Failure: BRep_API: command not done",
      stage: "shell_idealisation",
    });
    expect(err).toBeInstanceOf(WorkerTaskError);
    expect((err as WorkerTaskError).message).toBe(
      "Standard_Failure: BRep_API: command not done",
    );
    expect((err as WorkerTaskError).stage).toBe("shell_idealisation");
  });

  test("a failure outside any step has no step", async () => {
    const err = await failedTask({ error: "busy" });
    expect(err).toBeInstanceOf(WorkerTaskError);
    expect((err as WorkerTaskError).stage).toBeNull();
  });

  test("a step the page does not know is an explicit protocol error", async () => {
    const err = await failedTask({ error: "boom", stage: "teleport" });
    expect((err as WorkerTaskError).stage).toBeNull();
    expect((err as WorkerTaskError).message).toContain(
      'unknown step "teleport"',
    );
    expect((err as WorkerTaskError).message).toContain("boom");
  });
});
