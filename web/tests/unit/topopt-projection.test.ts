// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-249: SIMP projects its design toward void and solid unless the user
// turns that off. A new optimization projects, and allows the iterations the
// rising projection sharpness needs; the level-set method has no such
// option; turned off, the settings say so; an analysis file keeps the choice,
// and a file written before the option ran without it, so it opens with the
// option off and its design reads as made with it off.

import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { DEFAULT_TOPOPT_SETTINGS } = await import("../../src/store/topOptSlice");
const { parseTopOptSettings } = await import("../../src/lib/topOptSettings");
const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile");
const { orderedDesignElements } = await import("../../src/lib/designElements");

const model = () => useModelStore.getState();

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

beforeEach(() => {
  model().reset();
});

describe("projecting the SIMP design", () => {
  test("is on in a new optimization, and the run is told so", () => {
    expect(DEFAULT_TOPOPT_SETTINGS.projection).toBe(true);
    const { settings } = parseTopOptSettings(model().topOpt);
    expect(settings?.projection).toBe(true);
  });

  test("a new optimization allows the iterations its projection stages need", () => {
    expect(DEFAULT_TOPOPT_SETTINGS.maxIterations).toBe("100");
  });

  test("turned off, says so in the settings", () => {
    model().setTopOptProjection(false);
    const { settings } = parseTopOptSettings(model().topOpt);
    expect(settings?.projection).toBe(false);
  });

  test("is off for the level-set method", () => {
    model().setTopOptMethod("level_set");
    const { settings } = parseTopOptSettings(model().topOpt);
    expect(settings?.projection).toBe(false);
  });

  test("is a setting of the design: a change sets the design aside, and back brings it back", () => {
    const { settings } = parseTopOptSettings(model().topOpt);
    if (settings === null) throw new Error("the default settings parse");
    const design = {
      density: new Float64Array([0.5]),
      history: [],
      converged: true,
      iterations: 12,
      run: settings,
    };
    model().setDensityResult(design);
    model().setTopOptProjection(false);
    expect(model().densityResult).toBeNull();
    model().setTopOptProjection(true);
    expect(model().densityResult).toEqual(design);
  });
});

describe("an analysis file", () => {
  const text = readFileSync(EXAMPLE, "utf8");
  const analysis = parseAnalysisFile(text);

  test("keeps the choice", () => {
    for (const projection of [true, false]) {
      const topOpt = { ...DEFAULT_TOPOPT_SETTINGS, projection };
      const loaded = parseAnalysisFile(
        serializeAnalysis({ ...analysis, topOpt }),
      );
      expect(loaded.topOpt).toEqual(topOpt);
    }
  });

  test("written before the option opens with it off, as its run was made", () => {
    const saved = editMeta(
      serializeAnalysis({ ...analysis, topOpt: DEFAULT_TOPOPT_SETTINGS }),
      (meta) => {
        delete meta.topOpt.projection;
      },
    );
    expect(parseAnalysisFile(saved).topOpt?.projection).toBe(false);
  });

  test("written before the option keeps its design, made with it off", () => {
    const run = {
      method: "simp" as const,
      objective: "min_compliance" as const,
      constraints: { volumeFraction: 0.5 },
      filterRadius: "auto" as const,
      maxIterations: 50,
      tolerance: 0.01,
      keepLoadsAndSupportsSolid: false,
      projection: false,
    };
    const design = {
      density: new Float64Array(
        orderedDesignElements(analysis.elements).length,
      ).fill(0.5),
      history: [
        { it: 1, objective: 1, compliance: 1, volume: 0.5, max_change: 0.001 },
      ],
      converged: true,
      iterations: 1,
      run,
    };
    const saved = editMeta(
      serializeAnalysis({
        ...analysis,
        topOpt: DEFAULT_TOPOPT_SETTINGS,
        densityResult: design,
      }),
      (meta) => {
        delete meta.topOpt.projection;
        delete meta.topOptRun.run.projection;
      },
    );
    expect(parseAnalysisFile(saved).densityResult?.run).toEqual(run);
  });

  test("that holds something other than a yes or no is refused", () => {
    const saved = editMeta(
      serializeAnalysis({ ...analysis, topOpt: DEFAULT_TOPOPT_SETTINGS }),
      (meta) => {
        meta.topOpt.projection = "yes";
      },
    );
    expect(() => parseAnalysisFile(saved)).toThrow(/projection/);
  });
});
