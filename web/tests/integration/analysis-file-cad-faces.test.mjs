// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: the CAD faces' measures travel in the analysis file, so a support
// on a whole CAD face shows its area after the file is opened again, as it
// did before saving (240 mm², not "–"). A file without them reads as before.

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");
const { groupArea } = await import("../../src/lib/groupSummary.ts");
const { loadFem } = await import("../support/wasm.mjs");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

const CAD_FACES = [
  { kind: "plane", area: 240, normal: [-1, 0, 0] },
  { kind: "cylinder", area: 37.5, axis: [0, 0, 1], radius: 1.6 },
  { kind: "cone", area: 12, axis: [0, 1, 0] },
  { kind: "other", area: 3.25 },
];

let text = "";
let analysis = null;

beforeAll(async () => {
  await loadFem();
  text = readFileSync(EXAMPLE, "utf8");
  analysis = parseAnalysisFile(text);
});

test("a file without CAD faces loads with none and saves unchanged", () => {
  expect(analysis.cadFaces).toBeNull();
  expect(serializeAnalysis(analysis)).toBe(text);
});

test("the CAD faces' measures round-trip", () => {
  const saved = serializeAnalysis({ ...analysis, cadFaces: CAD_FACES });
  const loaded = parseAnalysisFile(saved);
  expect(loaded.cadFaces).toEqual(CAD_FACES);
  expect(serializeAnalysis(loaded)).toBe(saved);
});

test("where a round face is on its axis stays with the CAD file", () => {
  const extent = {
    from: [0, 0, 0],
    to: [0, 0, 4],
    radii: [1.6, 1.6],
    hollow: true,
  };
  const cadFaces = CAD_FACES.map((face) =>
    face.kind === "cylinder" ? { ...face, extent } : face,
  );
  const saved = serializeAnalysis({ ...analysis, cadFaces });
  expect(saved).toBe(serializeAnalysis({ ...analysis, cadFaces: CAD_FACES }));
});

test("a support on a whole CAD face shows its area after loading", () => {
  const loaded = parseAnalysisFile(
    serializeAnalysis({ ...analysis, cadFaces: CAD_FACES }),
  );
  const face = {
    id: 1,
    label: "Face 1",
    nodeIds: [1],
    geometry: "face",
    cadFaceId: 1,
  };
  expect(groupArea([face], loaded.cadFaces, null)).toEqual({
    state: "measured",
    area: 240,
    repeated: [],
  });
});

test("a CAD face of the wrong shape is refused", () => {
  const saved = serializeAnalysis({ ...analysis, cadFaces: CAD_FACES });
  for (const wrong of [
    [{ kind: "plane", area: 1 }],
    [{ kind: "sphere", area: 1 }],
    [{ kind: "other", area: -1 }],
    [{ kind: "cylinder", area: 1, axis: [0, 0, 1] }],
    "faces",
  ])
    expect(() =>
      parseAnalysisFile(
        editMeta(saved, (meta) => {
          meta.cadFaces = wrong;
        }),
      ),
    ).toThrow('"cadFaces"');
});
