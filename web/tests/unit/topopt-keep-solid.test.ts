// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-644: the elements at loads and supports stay solid unless the user
// turns that off. A new optimization keeps them; turned off, the settings are
// the ones a run made before the option sent; the choice is a setting like
// the others, and an analysis file keeps it. A file written before the
// option ran without the layer, so it opens with the option off.

import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { DEFAULT_TOPOPT_SETTINGS } = await import("../../src/store/topOptSlice");
const { parseTopOptSettings } = await import("../../src/lib/topOptSettings");
const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile");

const model = () => useModelStore.getState();

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

beforeEach(() => {
  model().reset();
});

describe("keeping the loads and supports solid", () => {
  test("is on in a new optimization, and the run is told so", () => {
    expect(DEFAULT_TOPOPT_SETTINGS.keepLoadsAndSupportsSolid).toBe(true);
    const { settings } = parseTopOptSettings(model().topOpt);
    expect(settings?.keepLoadsAndSupportsSolid).toBe(true);
  });

  test("turned off, sends the settings a run without the option sent", () => {
    model().setKeepLoadsAndSupportsSolid(false);
    const { settings } = parseTopOptSettings(model().topOpt);
    expect(settings).not.toBeNull();
    expect(settings !== null && "keepLoadsAndSupportsSolid" in settings).toBe(
      false,
    );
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
    model().setKeepLoadsAndSupportsSolid(false);
    expect(model().densityResult).toBeNull();
    model().setKeepLoadsAndSupportsSolid(true);
    expect(model().densityResult).toEqual(design);
  });
});

describe("an analysis file", () => {
  const text = readFileSync(EXAMPLE, "utf8");
  const analysis = parseAnalysisFile(text);

  test("keeps the choice", () => {
    for (const keep of [true, false]) {
      const topOpt = {
        ...DEFAULT_TOPOPT_SETTINGS,
        keepLoadsAndSupportsSolid: keep,
      };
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
        delete meta.topOpt.keepLoadsAndSupportsSolid;
      },
    );
    expect(parseAnalysisFile(saved).topOpt?.keepLoadsAndSupportsSolid).toBe(
      false,
    );
  });

  test("that holds something other than a yes or no is refused", () => {
    const saved = editMeta(
      serializeAnalysis({ ...analysis, topOpt: DEFAULT_TOPOPT_SETTINGS }),
      (meta) => {
        meta.topOpt.keepLoadsAndSupportsSolid = "yes";
      },
    );
    expect(() => parseAnalysisFile(saved)).toThrow(/keepLoadsAndSupportsSolid/);
  });
});
