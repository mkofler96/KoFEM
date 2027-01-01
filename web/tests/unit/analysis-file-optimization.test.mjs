// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: a finished topology optimization travels in the analysis file —
// its density, level set, history and convergence, and the settings it ran
// with — and reopens with its study and its density plot, as it was saved.
// A file without one reads and saves as before.

import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");
const { orderedDesignElements } =
  await import("../../src/lib/designElements.ts");
const { useModelStore } = await import("../../src/store/modelStore.ts");
const { lacksLoadPathCheck, loadPathBrokenNotice } =
  await import("../../src/lib/topOptConvergence.ts");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

const { followUnsavedWork, hasUnsavedWork, markSaved } =
  await import("../../src/lib/unsavedWork.ts");
const { recordLoadPathCheck } = await import("../../src/lib/loadPathCheck.ts");

let text = "";
let analysis = null;
let run = null;

beforeAll(() => {
  text = readFileSync(EXAMPLE, "utf8");
  analysis = parseAnalysisFile(text);
  const count = orderedDesignElements(analysis.elements).length;
  run = {
    density: Float64Array.from(
      { length: count },
      (_, i) => (i % 10) / 10 + 0.001,
    ),
    levelSet: Float64Array.from(
      { length: analysis.nodes.length },
      (_, i) => i - 3.5,
    ),
    history: [
      {
        it: 1,
        objective: 12.5,
        compliance: 12.5,
        volume: 0.6,
        max_change: 0.2,
      },
      {
        it: 2,
        objective: 10.25,
        compliance: 10.25,
        volume: 0.5,
        max_change: 0.004,
      },
    ],
    outcome: "converged",
    iterations: 2,
    run: {
      method: "level_set",
      objective: "min_compliance",
      constraints: { volumeFraction: 0.5 },
      filterRadius: "auto",
      maxIterations: 50,
      tolerance: 0.01,
      keepLoadsAndSupportsSolid: false,
      projection: false,
    },
  };
});

test("a file without an optimization loads with none and saves unchanged", () => {
  expect(analysis.densityResult).toBeNull();
  expect(serializeAnalysis(analysis)).toBe(text);
});

test("a finished optimization round-trips", () => {
  const saved = serializeAnalysis({ ...analysis, densityResult: run });
  const loaded = parseAnalysisFile(saved);
  expect(loaded.densityResult).toEqual(run);
  expect(serializeAnalysis(loaded)).toBe(saved);
});

test("it reopens with its study and its density plot", () => {
  const loaded = parseAnalysisFile(
    serializeAnalysis({ ...analysis, densityResult: run }),
  );
  useModelStore.getState().loadAnalysis(loaded);
  const state = useModelStore.getState();
  expect(state.densityResult).toEqual(run);
  expect(state.studies.map((study) => study.kind)).toContain("topopt");
  expect(state.resultPlots.map((plot) => plot.source)).toContain("density");
});

// KOF-629: a cancelled run's design is saved as cancelled, so it reopens
// marked as not converged; a file from before carries no mark.
test("a cancelled design round-trips with its mark", () => {
  const cancelled = { ...run, outcome: "cancelled" };
  const saved = serializeAnalysis({ ...analysis, densityResult: cancelled });
  const loaded = parseAnalysisFile(saved);
  expect(loaded.densityResult).toEqual(cancelled);
  expect(serializeAnalysis(loaded)).toBe(saved);
});

test("a file saved before the mark loads as a design that ended by itself", () => {
  const capped = { ...run, outcome: "limit" };
  const saved = serializeAnalysis({ ...analysis, densityResult: capped });
  expect(saved).not.toContain('"cancelled"');
  expect(parseAnalysisFile(saved).densityResult.outcome).toBe("limit");
});

test("a cancelled design must not claim it converged", () => {
  const saved = serializeAnalysis({
    ...analysis,
    densityResult: { ...run, outcome: "cancelled" },
  });
  expect(() =>
    parseAnalysisFile(
      editMeta(saved, (meta) => {
        meta.topOptRun.converged = true;
      }),
    ),
  ).toThrow('"topOptRun"');
});

test("a density that does not fit the mesh is refused", () => {
  const short = { ...run, density: run.density.subarray(1) };
  expect(() =>
    parseAnalysisFile(serializeAnalysis({ ...analysis, densityResult: short })),
  ).toThrow(/Density/);
  const saved = serializeAnalysis({ ...analysis, densityResult: run });
  expect(() =>
    parseAnalysisFile(
      editMeta(saved, (meta) => {
        meta.topOptRun.iterations = "two";
      }),
    ),
  ).toThrow('"topOptRun"');
});

// KOF-671: the run's own check travels with the design, so a design that
// falls apart says so when it reopens.
describe("the load-path check", () => {
  const save = (design) =>
    serializeAnalysis({ ...analysis, densityResult: design });
  const broken = () => ({
    ...run,
    loadPathBroken: true,
    lengthScale: 3,
    fullCompliance: 9,
  });

  test("a broken load path round-trips with its notice", () => {
    const saved = save(broken());
    const loaded = parseAnalysisFile(saved).densityResult;
    expect(loaded).toEqual(broken());
    const notice = loadPathBrokenNotice(loaded, "en");
    expect(notice).toContain("The design falls apart");
    expect(notice).toBe(loadPathBrokenNotice(broken(), "en"));
    expect(serializeAnalysis(parseAnalysisFile(saved))).toBe(saved);
  });

  test("a design that passed the check reopens as checked", () => {
    const sound = { ...broken(), loadPathBroken: false };
    expect(parseAnalysisFile(save(sound)).densityResult).toEqual(sound);
  });

  test.each([
    ["loadPathBroken", "yes"],
    ["loadPathBroken", null],
    ["lengthScale", "3"],
    ["lengthScale", 0],
    ["fullCompliance", -9],
    ["fullCompliance", null],
  ])("a file whose %s is %p is refused", (field, value) => {
    const edited = editMeta(save(broken()), (meta) => {
      meta.topOptRun[field] = value;
    });
    expect(() => parseAnalysisFile(edited)).toThrow('"topOptRun"');
  });

  test("a broken load path without its length scale is refused", () => {
    const edited = editMeta(save(broken()), (meta) => {
      delete meta.topOptRun.lengthScale;
    });
    expect(() => parseAnalysisFile(edited)).toThrow('"topOptRun"');
  });

  test("a file from before the check was saved opens, and asks for it", () => {
    const loaded = parseAnalysisFile(save(run));
    expect(loaded.densityResult).toEqual(run);
    useModelStore.getState().loadAnalysis(loaded);
    expect(useModelStore.getState().loadPathCheckWanted).toBe(true);
    useModelStore.getState().loadAnalysis(parseAnalysisFile(save(broken())));
    expect(useModelStore.getState().loadPathCheckWanted).toBe(false);
  });

  describe("made again on an opened design", () => {
    const state = () => useModelStore.getState();
    const check = { loadPathBroken: true, lengthScale: 3 };
    beforeEach(() => {
      state().loadAnalysis(parseAnalysisFile(save(run)));
      markSaved(state());
    });

    test("it completes the design and is at no moment unsaved work", () => {
      const told = [];
      const stop = followUnsavedWork((unsaved) => told.push(unsaved));
      recordLoadPathCheck(check);
      stop();
      expect(state().densityResult).toEqual({ ...run, ...check });
      expect(told).toEqual([false]);
      expect(hasUnsavedWork()).toBe(false);
    });

    test("any other change to the design still is unsaved work", () => {
      recordLoadPathCheck(check);
      state().setDensityResult({ ...state().densityResult, fullCompliance: 9 });
      expect(hasUnsavedWork()).toBe(true);
    });

    test("it does not save a design that was unsaved before", () => {
      state().setDensityResult({ ...run });
      recordLoadPathCheck(check);
      expect(hasUnsavedWork()).toBe(true);
    });

    test("a look at other settings meanwhile keeps the answer", () => {
      state().setTopOptSetting("tolerance", "0.5");
      expect(state().densityResult).toBeNull();
      recordLoadPathCheck(check);
      expect(state().parkedDesign.loadPathBroken).toBe(true);
    });
  });
});

// Which designs of older files are checked: those whose run made the check.
test.each([
  ["a converged level set", {}, true],
  ["a capped level set", { outcome: "limit" }, true],
  ["a converged crisp design", { levelSet: undefined, projection: true }, true],
  [
    "a capped crisp design",
    { levelSet: undefined, projection: true, outcome: "limit" },
    false,
  ],
  ["a converged plain design", { levelSet: undefined }, false],
  ["a design with its check", { loadPathBroken: false }, false],
])("%s lacks its check: %p -> %p", (_, { projection, ...changes }, lacks) => {
  const design = {
    ...run,
    ...changes,
    run: { ...run.run, projection: projection === true },
  };
  expect(lacksLoadPathCheck(design)).toBe(lacks);
});
