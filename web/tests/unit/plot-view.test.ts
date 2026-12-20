// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each result plot keeps its own legend range, nodal averaging, deformation
// scale and probes, and can be renamed (KOF-631). Showing a plot draws its
// settings; changing a setting changes the shown plot's only. A new model
// starts with the default averaging, whatever the last one used.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { plotLabel } = await import("../../src/store/studySlice");
const { DEFAULT_AVERAGING } = await import("../../src/lib/resultAveraging");
const { AUTO_DEFORM_SCALE } = await import("../../src/lib/deformScale");

const store = () => useModelStore.getState();

function showPlot(id: number): void {
  store().selectTreeNode({
    group: "results",
    target: { type: "item", kind: "plot", id },
  });
}

// Two plots of a static result: von Mises and Uy.
function twoPlots(): [number, number] {
  store().reset();
  const vonMises = store().addResultPlot("static", "Von Mises stress");
  const uy = store().addResultPlot("static", "Uy");
  showPlot(vonMises);
  return [vonMises, uy];
}

describe("per-plot settings", () => {
  beforeEach(() => store().reset());

  test("the legend range stays with its plot", () => {
    const [vonMises, uy] = twoPlots();
    store().setLegendRange({ min: 0, max: 40 });
    showPlot(uy);
    expect(store().resultType).toBe("Uy");
    expect(store().legendRange).toBeNull();
    showPlot(vonMises);
    expect(store().legendRange).toEqual({ min: 0, max: 40 });
  });

  test("a plot keeps the range of each field it has shown", () => {
    const [vonMises] = twoPlots();
    store().setLegendRange({ min: 0, max: 40 });
    store().setPlotField(vonMises, "Uy");
    expect(store().legendRange).toBeNull();
    store().setPlotField(vonMises, "Von Mises stress");
    expect(store().legendRange).toEqual({ min: 0, max: 40 });
  });

  test("averaging, deformation scale and probes stay with their plot", () => {
    const [vonMises, uy] = twoPlots();
    const patch = {
      method: "patch" as const,
      threshold: 0.5,
      acrossBodies: false,
    };
    store().setResultAveraging(patch);
    store().setDeformScale({ mode: "manual", factor: 50 });
    store().addProbe([1, 2, 3], { triangle: [0, 1, 2] });
    showPlot(uy);
    expect(store().resultAveraging).toEqual(DEFAULT_AVERAGING);
    expect(store().deformScale).toEqual(AUTO_DEFORM_SCALE);
    expect(store().probes).toEqual([]);
    showPlot(vonMises);
    expect(store().resultAveraging).toEqual(patch);
    expect(store().deformScale).toEqual({ mode: "manual", factor: 50 });
    expect(store().probes.map((p) => p.point)).toEqual([[1, 2, 3]]);
  });

  test("a plot's settings are one plain, serialisable object", () => {
    const [vonMises] = twoPlots();
    store().setLegendRange({ min: 0, max: 40 });
    store().addProbe([1, 2, 3], { cadFaceId: 4 });
    const plot = store().resultPlots.find((p) => p.id === vonMises);
    expect(JSON.parse(JSON.stringify(plot))).toEqual({
      id: vonMises,
      source: "static",
      field: "Von Mises stress",
      section: null,
      name: null,
      view: {
        legendRanges: { "Von Mises stress": { min: 0, max: 40 } },
        averaging: DEFAULT_AVERAGING,
        deformScale: AUTO_DEFORM_SCALE,
        probes: [{ id: 1, point: [1, 2, 3], cadFaceId: 4 }],
      },
    });
  });

  test("a plot can be renamed, and an empty name gives back the field's", () => {
    const [vonMises, uy] = twoPlots();
    const second = store().addResultPlot("static", "Uy");
    store().renamePlot(second, "Uy at the tip");
    const plot = (id: number) => store().resultPlots.find((p) => p.id === id)!;
    expect(plotLabel(plot(second))).toBe("Uy at the tip");
    expect(plotLabel(plot(uy))).toBe("uy");
    store().renamePlot(second, "  ");
    expect(plotLabel(plot(second))).toBe("uy");
    expect(plotLabel(plot(vonMises))).toBe("Von Mises stress");
  });

  test("with no plot shown, a new field drops the old field's range", () => {
    store().reset();
    store().setResultType("Von Mises stress");
    store().setLegendRange({ min: 0, max: 40 });
    store().setResultType("Uy");
    expect(store().legendRange).toBeNull();
  });

  test("averaging does not carry over to the next model", () => {
    twoPlots();
    store().setResultAveraging({
      method: "none",
      threshold: 1,
      acrossBodies: true,
    });
    store().reset();
    expect(store().resultAveraging).toEqual(DEFAULT_AVERAGING);
  });
});
