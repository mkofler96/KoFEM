// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The default material is structural steel with everything a first analysis
// needs (KOF-562): a temperature change has an expansion coefficient to act
// on, and Results have a yield strength to give a safety factor against. A
// saved file keeps what it was saved with: a material without them opens
// without them.

import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { defaultMaterial } = await import("../../src/store/materialSlice");
const { parseAnalysisFile } = await import("../../src/lib/analysisFile");

beforeEach(() => useModelStore.getState().reset());

test("the default material carries α and a yield strength", () => {
  expect(defaultMaterial()).toMatchObject({
    young: 210000,
    poisson: 0.3,
    density: 7.85e-9,
    expansion: 12e-6,
    yieldStrength: 235,
  });
});

test("a new model starts with that material", () => {
  const [material] = useModelStore.getState().materials;
  expect(material.expansion).toBe(12e-6);
  expect(material.yieldStrength).toBe(235);
});

test("a saved file without α or yield strength opens with both absent", () => {
  const text = readFileSync(
    new URL(
      "../../../examples/gallery/site/cantilever-beam.vtu",
      import.meta.url,
    ),
    "utf8",
  );
  const analysis = parseAnalysisFile(text);
  // The stored example predates both fields.
  expect(
    analysis.materials.every(
      (m) => m.expansion === undefined && m.yieldStrength === undefined,
    ),
  ).toBe(true);
  useModelStore.getState().loadAnalysis(analysis);
  const loaded = useModelStore.getState().materials;
  expect(loaded.length).toBe(analysis.materials.length);
  for (const m of loaded) {
    expect(m.expansion).toBeUndefined();
    expect(m.yieldStrength).toBeUndefined();
  }
});
