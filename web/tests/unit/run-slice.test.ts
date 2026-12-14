// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One run at a time in the solver worker (KOF-617): the store says which one,
// and every button that starts another asks it first.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore.ts");
const { selectRunning } = await import("../../src/store/runSlice.ts");

const store = () => useModelStore.getState();

function begin(kind: Parameters<ReturnType<typeof store>["beginRun"]>[0]) {
  const id = store().beginRun(kind);
  if (id === null) throw new Error(`the ${kind} run did not start`);
  return id;
}

describe("the run in the solver worker", () => {
  beforeEach(() => store().reset());

  test("a second run does not start while one is going", () => {
    const mesh = begin("mesh");
    expect(store().beginRun("solve")).toBeNull();
    expect(store().activeRun).toEqual({ id: mesh, kind: "mesh" });
    store().endRun(mesh, "finished");
    expect(store().activeRun).toBeNull();
    expect(store().beginRun("solve")).not.toBeNull();
  });

  test("a panel reads whether its own kind of run is going", () => {
    const meshing = selectRunning("mesh");
    expect(meshing(store())).toBe(false);
    const mesh = begin("mesh");
    expect(meshing(store())).toBe(true);
    expect(selectRunning("solve")(store())).toBe(false);
    store().endRun(mesh, "finished");
    expect(meshing(store())).toBe(false);
  });

  // A cancelled run's promise settles after the next run may have started.
  test("a run that was ended cannot end the next one", () => {
    const cancelled = begin("mesh");
    store().endRun(cancelled, "finished");
    const solve = begin("solve");
    expect(store().runIsActive(cancelled)).toBe(false);
    store().endRun(cancelled, "finished");
    expect(store().runIsActive(solve)).toBe(true);
  });

  test("New analysis ends the run of the model it discards", () => {
    const mesh = begin("mesh");
    store().reset();
    expect(store().runIsActive(mesh)).toBe(false);
    expect(store().activeRun).toBeNull();
    expect(store().beginRun("solve")).not.toBeNull();
  });

  // A run that the user cancelled says so, for the code still awaiting it
  // (KOF-630); one that New analysis took away or that finished does not.
  test("a cancelled run is told from one that ended otherwise", () => {
    const study = begin("study");
    store().endRun(study, "cancelled");
    expect(store().runEnd(study)).toBe("cancelled");
    const mesh = begin("mesh");
    store().endRun(mesh, "finished");
    expect(store().runEnd(mesh)).toBe("finished");
    expect(store().runEnd(study)).toBeNull();
    const solve = begin("solve");
    store().reset();
    expect(store().runEnd(solve)).toBeNull();
  });
});
