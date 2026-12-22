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

// A streamed design that brings the history from `from` up to `it`.
const piece = (it: number, from = 0) => ({
  it,
  density: new Float64Array([0.2, 0.9, 0.6]),
  historyFrom: from,
  history: history.slice(from, it),
  lengthScale: 7.5,
});

const stream = (it: number, from = 0) =>
  useModelStore.getState().streamLiveDesign(piece(it, from), settings());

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
    stream(3);
    useModelStore.getState().keepCancelledDesign();
    const kept = useModelStore.getState().densityResult;
    expect(kept).not.toBeNull();
    expect(kept?.outcome).toBe("cancelled");
    expect(kept?.iterations).toBe(3);
    expect(Array.from(kept?.density ?? [])).toEqual([0.2, 0.9, 0.6]);
    expect(kept?.history).toEqual(history);
    expect(kept?.lengthScale).toBe(7.5);
    expect(kept?.run).toEqual(settings());
    expect(useModelStore.getState().activeResult).toBe("density");
  });

  // KOF-666: the new run's design and chart show from its start, not the
  // previous run's summary until its first iteration.
  test("a new run sets the previous run's design aside as it starts", () => {
    const store = useModelStore.getState();
    store.beginRun("optimize");
    stream(3);
    useModelStore.getState().keepCancelledDesign();
    useModelStore.setState({ activeRun: null });
    expect(useModelStore.getState().densityResult).not.toBeNull();

    useModelStore.getState().beginRun("optimize");
    useModelStore.getState().startTopOptRun();
    const started = useModelStore.getState();
    expect(started.densityResult).toBeNull();
    expect(started.liveDensity).toBeNull();
    expect(started.mode).toBe("results");
    expect(started.activeResult).toBe("density");
  });

  test("keeps the level set of a level-set run", () => {
    const store = useModelStore.getState();
    store.beginRun("optimize");
    const levelSet = new Float64Array([-1, 0.5, 2]);
    store.streamLiveDesign(
      { ...piece(2), levelSet, loadPathBroken: false },
      settings(),
    );
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult?.levelSet).toEqual(levelSet);
    expect(useModelStore.getState().densityResult?.loadPathBroken).toBe(false);
  });

  // The level set's broken-load-path warning (KOF-629) holds for a cancelled
  // design as for a finished one.
  test("keeps whether a level-set design still carries the load", () => {
    const store = useModelStore.getState();
    store.beginRun("optimize");
    store.streamLiveDesign(
      { ...piece(2), levelSet: new Float64Array(3), loadPathBroken: true },
      settings(),
    );
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult?.loadPathBroken).toBe(true);
  });

  test("adds up the history the designs stream piece by piece", () => {
    useModelStore.getState().beginRun("optimize");
    stream(1);
    stream(3, 1);
    expect(useModelStore.getState().liveDensity?.history).toEqual(history);
    // A capped run that falls back streams an earlier design.
    stream(2, 2);
    expect(useModelStore.getState().liveDensity?.history).toEqual(
      history.slice(0, 2),
    );
    expect(useModelStore.getState().liveDensity?.it).toBe(2);
  });

  test("a piece that starts past the history held is refused", () => {
    useModelStore.getState().beginRun("optimize");
    stream(1);
    expect(() => stream(3, 2)).toThrow("history");
  });

  test("before the first iteration there is nothing to keep", () => {
    useModelStore.getState().beginRun("optimize");
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult).toBeNull();
  });

  test("a design streamed by no running optimization is not kept", () => {
    stream(3);
    useModelStore.getState().keepCancelledDesign();
    expect(useModelStore.getState().densityResult).toBeNull();
  });

  test("Run again keeps the iteration limit and asks for a fresh run", () => {
    const store = useModelStore.getState();
    store.setTopOptSetting("maxIterations", "100");
    store.beginRun("optimize");
    stream(3);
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
      outcome: "limit",
      iterations: 10,
    });
    useModelStore.getState().rerunTopOpt();
    expect(useModelStore.getState().topOpt.maxIterations).toBe("20");
  });
});

describe("a cancelled design never reads as converged", () => {
  const cancelled = { outcome: "cancelled" as const, iterations: 85 };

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
        outcome: "converged",
        iterations: 12,
      }),
    ).toBe("crane_hook_topopt_t0.50.stl");
  });
});
