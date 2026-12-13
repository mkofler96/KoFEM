// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One run at a time in the solver worker (KOF-617): the store says which one,
// and every button that starts another asks it first.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore.ts");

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
    store().endRun(mesh);
    expect(store().activeRun).toBeNull();
    expect(store().beginRun("solve")).not.toBeNull();
  });

  test("the flags the panels read follow the run", () => {
    const flags = () => {
      const { isRunning, isMeshing, isOptimizing } = store();
      return { isRunning, isMeshing, isOptimizing };
    };
    const off = { isRunning: false, isMeshing: false, isOptimizing: false };
    expect(flags()).toEqual(off);
    for (const [kind, flag] of [
      ["geometry", "isRunning"],
      ["solve", "isRunning"],
      ["study", "isRunning"],
      ["mesh", "isMeshing"],
      ["optimize", "isOptimizing"],
    ] as const) {
      const id = begin(kind);
      expect(flags()).toEqual({ ...off, [flag]: true });
      store().endRun(id);
      expect(flags()).toEqual(off);
    }
  });

  // A cancelled run's promise settles after the next run may have started.
  test("a run that was ended cannot end the next one", () => {
    const cancelled = begin("mesh");
    store().endRun(cancelled);
    const solve = begin("solve");
    expect(store().runIsActive(cancelled)).toBe(false);
    store().endRun(cancelled);
    expect(store().runIsActive(solve)).toBe(true);
  });

  test("New analysis ends the run of the model it discards", () => {
    const mesh = begin("mesh");
    store().reset();
    expect(store().runIsActive(mesh)).toBe(false);
    expect(store().isMeshing).toBe(false);
    expect(store().beginRun("solve")).not.toBeNull();
  });
});
