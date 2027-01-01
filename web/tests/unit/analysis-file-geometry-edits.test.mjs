// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The edits of the CAD file an analysis was made with travel in its file, so
// that the faces it names are found on the file again. A file without edits
// is written and read as before.

import { expect, test } from "bun:test";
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
const analysis = parseAnalysisFile(readFileSync(EXAMPLE, "utf8"));
const EDITS = [
  {
    type: "split_geometry",
    edit: {
      split: {
        mode: "faces",
        origin: [5, 0, 0],
        normal: [1, 0, 0],
        faceIds: [3],
      },
    },
  },
];
const edited = serializeAnalysis({ ...analysis, geometryEdits: EDITS });

test("a file without edits says nothing of them", () => {
  expect(analysis.geometryEdits).toEqual([]);
  editMeta(serializeAnalysis(analysis), (meta) => {
    expect(meta).not.toHaveProperty("geometryEdits");
  });
});

test("the edits come back from the file, into the open model and out again", () => {
  const read = parseAnalysisFile(edited);
  expect(read.geometryEdits).toEqual(EDITS);
  useModelStore.getState().loadAnalysis(read);
  const saved = serializeAnalysis(useModelStore.getState());
  expect(parseAnalysisFile(saved).geometryEdits).toEqual(EDITS);
  useModelStore.getState().reset();
  expect(useModelStore.getState().geometryEdits).toEqual([]);
});

test.each([
  ["no list", "split", "not a list"],
  ["an edit this KoFEM does not have", [{ type: "melt", edit: {} }], "melt"],
  ["an edit that says nothing", [{ type: "close_gaps" }], "close_gaps"],
])("%s is refused", (_, geometryEdits, reason) => {
  const file = editMeta(edited, (meta) => {
    meta.geometryEdits = geometryEdits;
  });
  expect(() => parseAnalysisFile(file)).toThrow(reason);
});
