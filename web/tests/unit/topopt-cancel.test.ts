// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: a cancelled topology optimization keeps its last design, marked
// "Cancelled at iteration N — not converged", and offers to run again. It
// never reads as a converged result.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import { notConvergedNotice } from "../../src/lib/topOptConvergence";
import { chartStatus } from "../../src/lib/topOptChart";
import { densityStlFileName } from "../../src/lib/densityField";
import { parseTopOptSettings } from "../../src/lib/topOptSettings";
import type { TopOptSettings } from "../../src/lib/solve/contracts";

const { useModelStore } = await import("../../src/store/modelStore");
const { DEFAULT_TOPOPT_SETTINGS } = await import("../../src/store/topOptSlice");

const settings = (): TopOptSettings => {
  const parsed = parseTopOptSettings(DEFAULT_TOPOPT_SETTINGS).settings;
  if (parsed === null) throw new Error("the default settings must parse");
  return parsed;
};

const history = [1, 2, 3].map((it) => ({
  it,
  objective: 10 / it,
  compliance: 10 / it,
  volume: 0.5,
  max_change: 0.1,
}));

const live = (it: number) => ({
  it,
  density: new Float64Array([0.2, 0.9, 0.6]),
  history: history.slice(0, it),
  lengthScale: 7.5,
  run: settings(),
});

describe("cancelling a run", () => {
  beforeEach(() => {
    useModelStore.setState({ activeRun: null });
    const state = useModelStore.getState();
    state.setTopOptSetting(
      "maxIterations",
      DEFAULT_TOPOPT_SETTINGS.maxIterations,
    );
    state.setDensityResult(null);
    state.setLiveDensity(null);
    state.clearTopOptRunRequest();
  });

  test("keeps the last streamed design, marked as cancelled and not converged", () => {
    const store = useModelStore.getState();
    store.beginRun("optimize");
    store.setLiveDensity(live(3));
    useModelStore.getState().keepCancelledDesign();
    const kept = useModelStore.getState().densityResult;
    expect(kept).not.toBeNull();
    expect(kept?.cancelled).toBe(true);
    expect(kept?.converged).toBe(false);
    expect(kept?.iterations).toBe(3);
    expect(Array.from(kept?.density ?? [])).toEqual([0.2, 0.9, 0.6]);
    expect(kept?.history).toEqual(history);
    expect(kept?.lengthScale).toBe(7.5);
    expect(kept?.run).toEqual(settings());
    expect(useModelStore.getState().activeResult).toBe("density");
  });

  test("keeps the level set of a level-set run", () => {
    const store = useModelStore.getState();
    store.beginRun("optimize");
    const levelSet = new Float64Array([-1, 0.5, 2]);
    store.setLiveDensity({ ...live(2), levelSet });
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult?.levelSet).toEqual(levelSet);
  });

  test("before the first iteration there is nothing to keep", () => {
    useModelStore.getState().beginRun("optimize");
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult).toBeNull();
  });

  test("a design streamed by no running optimization is not kept", () => {
    useModelStore.getState().setLiveDensity(live(3));
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult).toBeNull();
  });

  test("Run again keeps the iteration limit and asks for a fresh run", () => {
    const store = useModelStore.getState();
    store.setTopOptSetting("maxIterations", "100");
    store.beginRun("optimize");
    store.setLiveDensity(live(3));
    useModelStore.getState().keepCancelledDesign();
    useModelStore.setState({ activeRun: null });
    useModelStore.getState().rerunTopOpt();
    const state = useModelStore.getState();
    expect(state.topOpt.maxIterations).toBe("100");
    expect(state.densityResult).toBeNull();
    expect(state.topOptRunRequested).toBe(true);
  });

  test("Run again on a capped run doubles its limit, as before", () => {
    useModelStore.getState().setDensityResult({
      density: new Float64Array([0.5]),
      history,
      converged: false,
      iterations: 10,
    });
    useModelStore.getState().rerunTopOpt();
    expect(useModelStore.getState().topOpt.maxIterations).toBe("20");
  });
});

describe("a cancelled design never reads as converged", () => {
  const cancelled = { converged: false, iterations: 85, cancelled: true };

  test("the notice says where it was cancelled", () => {
    expect(notConvergedNotice(cancelled)).toBe(
      "Cancelled at iteration 85 — not converged",
    );
  });

  test("so does the chart's header", () => {
    expect(chartStatus(false, 85, "100", cancelled)).toBe(
      "Cancelled at iteration 85 — not converged",
    );
  });

  test("the exported shape's file name says it was cancelled", () => {
    expect(densityStlFileName("crane hook", 0.5, cancelled)).toBe(
      "crane_hook_topopt_t0.50_cancelled_it85.stl",
    );
    expect(
      densityStlFileName("crane hook", 0.5, {
        converged: true,
        iterations: 12,
      }),
    ).toBe("crane_hook_topopt_t0.50.stl");
  });
});
