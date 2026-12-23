// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: the result plots travel in the analysis file with their own
// settings (KOF-631: field, cut, name, colour-bar limits, averaging,
// deformation scale and probes), and the file reopens on the plot it was
// saved on. The QA test saved 3 plots, 4 probes and ×10 and got back 1 plot,
// no probes and an automatic scale. A file without plots opens as before.

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");
const { useModelStore } = await import("../../src/store/modelStore.ts");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

let text = "";
let analysis = null;
// The example with a static result to plot (zero displacements on its mesh):
// the gallery files carry none.
let solved = null;

const view = (over) => ({
  legendRanges: {},
  averaging: { method: "element", threshold: 1, acrossBodies: true },
  deformScale: { mode: "auto" },
  probes: [],
  ...over,
});

const PLOTS = [
  {
    id: 1,
    source: "static",
    field: "Von Mises stress",
    section: null,
    name: null,
    view: view({
      legendRanges: { "Von Mises stress": { min: 0, max: 120 } },
      averaging: { method: "none", threshold: 1, acrossBodies: true },
      deformScale: { mode: "manual", factor: 10 },
      probes: [
        { id: 1, point: [500, 50, 100], cadFaceId: 3 },
        { id: 2, point: [900, 50, 100], cadFaceId: 3 },
      ],
    }),
  },
  {
    id: 2,
    source: "static",
    field: "Displacement (magnitude)",
    section: null,
    name: "Tip deflection",
    view: view({ probes: [{ id: 3, point: [1000, 50, 50], cadFaceId: 2 }] }),
  },
  {
    id: 4,
    source: "static",
    field: "Ux",
    section: { axis: 0, position: 0.3, flipped: true },
    name: null,
    view: view({
      averaging: { method: "patch", threshold: 0.5, acrossBodies: false },
      probes: [{ id: 5, point: [300, 0, 50], triangle: [1, 2, 3] }],
    }),
  },
];

beforeAll(() => {
  text = readFileSync(EXAMPLE, "utf8");
  analysis = parseAnalysisFile(text);
  solved = parseAnalysisFile(
    serializeAnalysis({
      ...analysis,
      result: { displacements: new Float64Array(3 * analysis.nodes.length) },
    }),
  );
});

const saved = () =>
  serializeAnalysis({
    ...solved,
    mode: "results",
    resultPlots: PLOTS,
    shownPlotId: 1,
  });

test("a file without plots loads with none saved and saves unchanged", () => {
  expect(analysis.resultPlots).toBeNull();
  expect(serializeAnalysis(analysis)).toBe(text);
});

test("3 plots, 4 probes and a ×10 scale come back as saved", () => {
  const loaded = parseAnalysisFile(saved());
  expect(loaded.resultPlots).toEqual(PLOTS);
  expect(loaded.shownPlotId).toBe(1);

  useModelStore.getState().loadAnalysis(loaded);
  const state = useModelStore.getState();
  expect(state.resultPlots).toEqual(PLOTS);
  expect(state.shownPlotId).toBe(1);
  // The shown plot's settings are the ones drawn.
  expect(state.deformScale).toEqual({ mode: "manual", factor: 10 });
  expect(state.resultAveraging.method).toBe("none");
  expect(state.legendRange).toEqual({ min: 0, max: 120 });
  expect(state.probes.map((probe) => probe.id)).toEqual([1, 2]);
  // New plots and probes number on after the saved ones.
  expect(state.nextPlotId).toBe(5);
  expect(state.nextProbeId).toBe(6);
});

test("an old file opens with one plot of its result, as before", () => {
  expect(solved.resultPlots).toBeNull();
  useModelStore.getState().loadAnalysis(solved);
  const state = useModelStore.getState();
  expect(state.resultPlots).toHaveLength(1);
  expect(state.resultPlots[0].view.probes).toEqual([]);
  expect(state.deformScale).toEqual({ mode: "auto" });
});

test("plots of the wrong shape, or of a run the file does not hold, are refused", () => {
  for (const wrong of [
    "plots",
    [{ ...PLOTS[0], id: 0 }],
    [{ ...PLOTS[0], source: "refinement" }],
    [{ ...PLOTS[0], source: "density" }],
    [{ ...PLOTS[0], field: "Temperature of the sun" }],
    [
      {
        ...PLOTS[0],
        view: { ...PLOTS[0].view, deformScale: { mode: "manual" } },
      },
    ],
    [
      {
        ...PLOTS[0],
        view: { ...PLOTS[0].view, probes: [{ id: 1, point: [0, 0] }] },
      },
    ],
    [PLOTS[0], { ...PLOTS[1], id: 1 }],
  ])
    expect(() =>
      parseAnalysisFile(
        editMeta(saved(), (meta) => {
          meta.resultPlots = wrong;
        }),
      ),
    ).toThrow('"resultPlots"');
  expect(() =>
    parseAnalysisFile(
      editMeta(saved(), (meta) => {
        meta.shownPlotId = 7;
      }),
    ),
  ).toThrow('"resultPlots"');
});
