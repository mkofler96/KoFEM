// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: a finished topology optimization travels in the analysis file —
// its density, level set, history and convergence, and the settings it ran
// with — and reopens with its study and its density plot, as it was saved.
// A file without one reads and saves as before.

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");
const { orderedDesignElements } =
  await import("../../src/lib/designElements.ts");
const { useModelStore } = await import("../../src/store/modelStore.ts");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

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
