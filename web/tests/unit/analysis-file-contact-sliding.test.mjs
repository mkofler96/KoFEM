// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Finite sliding of contacts (KOF-597) travels in the analysis file as
// `contactSliding: "finite"`, written only while it is on, so a file without
// it is written and read as before (small sliding), and any other value is
// refused rather than dropped.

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

// The file, saved with finite sliding on, with its KoFEM metadata edited by
// `change`.
function withMeta(change) {
  const saved = serializeAnalysis({ ...analysis, finiteSliding: true });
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

test("a file without the option loads with small sliding and saves unchanged", () => {
  expect(analysis.finiteSliding).toBe(false);
  expect(serializeAnalysis(analysis)).toBe(text);
});

test("finite sliding round-trips", () => {
  const saved = serializeAnalysis({ ...analysis, finiteSliding: true });
  expect(saved).not.toBe(text);
  const loaded = parseAnalysisFile(saved);
  expect(loaded.finiteSliding).toBe(true);
  expect(serializeAnalysis(loaded)).toBe(saved);
});

test("small sliding is not written", () => {
  expect(serializeAnalysis({ ...analysis, finiteSliding: false })).toBe(text);
});

test("any other sliding is refused", () => {
  for (const wrong of ["small", "Finite", true, 1, null, {}])
    expect(() =>
      parseAnalysisFile(
        withMeta((meta) => {
          meta.contactSliding = wrong;
        }),
      ),
    ).toThrow(/contactSliding/);
});
