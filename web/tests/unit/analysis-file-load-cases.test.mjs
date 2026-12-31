// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Load cases (KOF-685) travel in the analysis file: the cases with their
// names and weights, the cases each load acts in, the one shown, and every
// case's result. A model with one case is written as before there were any,
// and a file whose loads and cases disagree is refused.

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

let text = "";
let analysis = null;

beforeAll(() => {
  text = readFileSync(EXAMPLE, "utf8");
  analysis = parseAnalysisFile(text);
});

const field = (length, factor) =>
  Float64Array.from({ length }, (_, k) => (factor * k) / 7);
const solved = (factor) => ({
  displacements: field(3 * analysis.nodes.length, factor),
  vonMises: field(analysis.elements.length, factor),
});

// The example under two cases, the second twice as strong and shown.
function twoCases() {
  const [load] = analysis.loadGroups;
  const first = solved(1);
  const second = {
    ...solved(2),
    contact: {
      nodeIds: [analysis.nodes[0].id],
      pressure: new Float64Array([2.5]),
      gap: new Float64Array([0]),
      closed: new Uint8Array([1]),
      area: new Float64Array([4]),
      contactIndex: new Uint32Array([0]),
      normal: new Float64Array([0, 0, 1]),
      force: 10,
      iterations: 3,
      general: null,
      stabilisation: null,
    },
  };
  return {
    ...analysis,
    loadGroups: [
      { ...load, loadCaseIds: [1] },
      { ...load, id: load.id + 1, name: "Braking", loadCaseIds: [1, 4] },
    ],
    loadCases: [
      { id: 1, name: "Own weight", weight: 1 },
      { id: 4, name: "Braking", weight: 2.5 },
    ],
    activeLoadCaseId: 4,
    nextLoadCaseId: 6,
    result: second,
    loadCaseResults: [
      { loadCaseId: 1, result: first },
      { loadCaseId: 4, result: second },
    ],
  };
}

function withMeta(saved, change) {
  const match = saved.match(/(Name="KoFEM"[^>]*>)([\s\S]*?)(<\/DataArray>)/);
  const bytes = Buffer.from(match[2].trim(), "base64");
  const meta = JSON.parse(bytes.subarray(4).toString("utf8"));
  change(meta);
  const json = Buffer.from(JSON.stringify(meta), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  return saved.replace(
    match[0],
    `${match[1]}\n${Buffer.concat([header, json]).toString("base64")}\n${match[3]}`,
  );
}

test("the cases, their loads and every result round-trip", () => {
  const state = twoCases();
  const saved = serializeAnalysis(state);
  const loaded = parseAnalysisFile(saved);
  for (const part of [
    "loadCases",
    "loadGroups",
    "activeLoadCaseId",
    "nextLoadCaseId",
    "result",
  ])
    expect(loaded[part]).toEqual(state[part]);
  expect(loaded.loadCaseResults).toHaveLength(2);
  for (const [k, { loadCaseId, result }] of loaded.loadCaseResults.entries()) {
    const given = state.loadCaseResults[k];
    expect(loadCaseId).toBe(given.loadCaseId);
    expect(result.displacements).toEqual(given.result.displacements);
    expect(result.vonMises).toEqual(given.result.vonMises);
    expect(result.contact).toEqual(given.result.contact);
  }
  // The shown case's result is the result, not a copy of it.
  expect(loaded.loadCaseResults[1].result).toBe(loaded.result);
  expect(serializeAnalysis(loaded)).toBe(saved);
});

test("unsolved cases are kept without results", () => {
  const loaded = parseAnalysisFile(
    serializeAnalysis({ ...twoCases(), result: null, loadCaseResults: [] }),
  );
  expect(loaded.loadCases).toHaveLength(2);
  expect(loaded.result).toBeNull();
  expect(loaded.loadCaseResults).toEqual([]);
});

test("a model with one case is written as before", () => {
  expect(analysis.loadCases).toEqual([]);
  expect(analysis.activeLoadCaseId).toBeNull();
  expect(analysis.loadCaseResults).toEqual([]);
  expect(serializeAnalysis(analysis)).not.toContain("_LoadCase");
});

test("loads and cases that disagree are refused", () => {
  const saved = serializeAnalysis(twoCases());
  for (const change of [
    (meta) => delete meta.loadCases,
    (meta) => (meta.loadCases.cases = meta.loadCases.cases.slice(0, 1)),
    (meta) => (meta.loadCases.cases[1].id = 1),
    (meta) => (meta.loadCases.cases[0].weight = 0),
    (meta) => (meta.loadCases.cases[0].name = " "),
    (meta) => (meta.loadCases.shown = 2),
    (meta) => (meta.loadCases.next = 4),
    (meta) => delete meta.loadGroups[0].loadCaseIds,
    (meta) => (meta.loadGroups[0].loadCaseIds = []),
    (meta) => (meta.loadGroups[0].loadCaseIds = [3]),
    (meta) => (meta.loadCases.otherResults[0].id = 4),
  ])
    expect(() => parseAnalysisFile(withMeta(saved, change))).toThrow(
      /load case/,
    );
});
