// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An opened analysis shows the sizes its mesh was made with (KOF-621). A file
// that does not record them opens with the geometry's suggestion in the size
// fields, and the Mesh panel says the mesh's own sizes are not recorded rather
// than passing the suggestion off as them.

import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile } = await import("../../src/lib/analysisFile");
const { useModelStore } = await import("../../src/store/modelStore");
const { meshSizesNote } = await import("../../src/store/geometrySlice");

const EXAMPLE = readFileSync(
  new URL(
    "../../../examples/gallery/site/cantilever-beam.vtu",
    import.meta.url,
  ),
  "utf8",
);
const RECORDED = { max: 25, min: 2.5, regions: {}, faces: {} };

function open(change: (meta: { meshSizes?: unknown }) => void) {
  useModelStore
    .getState()
    .loadAnalysis(parseAnalysisFile(editMeta(EXAMPLE, change)));
  return useModelStore.getState();
}

function noteOf(state: ReturnType<typeof open>) {
  return meshSizesNote(
    state.nodes.length > 0,
    state.meshSizes,
    state.maxElementSize,
    state.minElementSize,
    state.properties,
    state.faceSizes,
  );
}

beforeEach(() => useModelStore.getState().reset());

test("a file that records its sizes opens with them, and the panel has nothing to add", () => {
  const state = open((meta) => {
    meta.meshSizes = RECORDED;
  });
  expect(state.meshSizes).toEqual(RECORDED);
  expect(state.maxElementSize).toBe("25");
  expect(state.minElementSize).toBe("2.5");
  expect(noteOf(state)).toBe("none");
});

test("a file without sizes says its mesh's sizes are not recorded", () => {
  const state = open((meta) => {
    delete meta.meshSizes;
  });
  expect(state.nodes.length).toBeGreaterThan(0);
  expect(state.meshSizes).toBeNull();
  expect(noteOf(state)).toBe("unrecorded");
});

test("typing other sizes over recorded ones asks for a regenerate", () => {
  const state = open((meta) => {
    meta.meshSizes = RECORDED;
  });
  expect(
    meshSizesNote(
      true,
      state.meshSizes,
      "12.5",
      "2.5",
      state.properties,
      state.faceSizes,
    ),
  ).toBe("changed");
});

test("without a mesh there is nothing to say about its sizes", () => {
  const state = useModelStore.getState();
  expect(noteOf(state)).toBe("none");
});
