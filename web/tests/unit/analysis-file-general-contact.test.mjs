// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contact between all bodies (KOF-502) travels in the analysis file with its
// candidate limit, as large deformation does: written only while it is on,
// so a file without it is written and read as before, and an entry of the
// wrong shape is refused rather than dropped.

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

// The file, saved with general contact on, with its KoFEM metadata edited by
// `change`.
function withMeta(change) {
  const saved = serializeAnalysis({
    ...analysis,
    generalContact: { limit: 0.3, finiteSliding: false },
  });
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

test("a file without general contact loads with it off and saves unchanged", () => {
  expect(analysis.generalContact).toBeNull();
  expect(serializeAnalysis(analysis)).toBe(text);
});

test("general contact, its limit and its sliding round-trip", () => {
  for (const limit of [0.3, null])
    for (const finiteSliding of [false, true]) {
      const saved = serializeAnalysis({
        ...analysis,
        generalContact: { limit, finiteSliding },
      });
      const loaded = parseAnalysisFile(saved);
      expect(loaded.generalContact).toEqual({ limit, finiteSliding });
      expect(serializeAnalysis(loaded)).toBe(saved);
    }
});

// Files written before sliding was set per contact (KOF-613) hold general
// contact as its limit alone, and were solved with small sliding.
test("general contact without a sliding loads with small sliding", () => {
  const loaded = parseAnalysisFile(
    withMeta((meta) => {
      meta.generalContact = { limit: 0.3 };
    }),
  );
  expect(loaded.generalContact).toEqual({ limit: 0.3, finiteSliding: false });
});

test("general contact turned off is not written", () => {
  expect(serializeAnalysis({ ...analysis, generalContact: null })).toBe(text);
});

test("general contact of the wrong shape is refused", () => {
  for (const wrong of [
    true,
    {},
    { limit: 0 },
    { limit: -1 },
    { limit: "0.3" },
    { limit: null, sliding: "small" },
    { limit: null, sliding: true },
  ])
    expect(() =>
      parseAnalysisFile(
        withMeta((meta) => {
          meta.generalContact = wrong;
        }),
      ),
    ).toThrow(/generalContact/);
});
