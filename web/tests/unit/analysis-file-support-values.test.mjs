// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A support's value per direction in a saved analysis file (KOF-620). Version
// 2 stores one value per held direction; a version 1 file, which held every
// direction of a support at one value, opens with that value in each. A
// support whose values do not match its directions is refused.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";
import { editMeta } from "../support/analysis-meta.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");

// The gallery's cantilever written as version 1, where a support held every
// direction at one value: support "Fixed end" holds Ux, Uy, Uz at 0.
const VERSION_1 = editMeta(
  readFileSync(
    new URL(
      "../../../examples/gallery/site/cantilever-beam.vtu",
      import.meta.url,
    ),
    "utf8",
  ),
  (meta) => {
    meta.version = 1;
    meta.bcGroups = meta.bcGroups.map(({ values, faces, ...group }) => {
      if (values === undefined) return { ...group, faces };
      if (values.some((value) => value !== values[0]))
        throw new Error(
          `support ${group.id} holds directions at different values`,
        );
      return { ...group, value: values[0], faces };
    });
  },
);

let analysis = null;
beforeAll(() => {
  analysis = parseAnalysisFile(VERSION_1);
});

function metaOf(saved) {
  let meta = null;
  editMeta(saved, (m) => {
    meta = m;
  });
  return meta;
}

describe("a support's values in an analysis file", () => {
  test("a version 1 support opens with its one value in each direction", () => {
    const v1 = metaOf(VERSION_1).bcGroups[0];
    expect(metaOf(VERSION_1).version).toBe(1);
    expect(analysis.bcGroups[0].dofs).toEqual(v1.dofs);
    expect(analysis.bcGroups[0].values).toEqual(v1.dofs.map(() => v1.value));
    expect(analysis.bcGroups[0]).not.toHaveProperty("value");
  });

  test("a value per direction survives save and open, as version 2", () => {
    const copy = structuredClone(analysis);
    copy.bcGroups[0].dofs = [0, 1, 2];
    copy.bcGroups[0].values = [0.5, 0.1, 0.6];
    const saved = serializeAnalysis(copy);
    expect(metaOf(saved).version).toBe(2);
    expect(parseAnalysisFile(saved).bcGroups[0].values).toEqual([
      0.5, 0.1, 0.6,
    ]);
  });

  test("a support whose values do not match its directions is refused", () => {
    const saved = editMeta(serializeAnalysis(analysis), (meta) => {
      meta.bcGroups[0].values = [0.5];
    });
    expect(() => parseAnalysisFile(saved)).toThrow(
      `Invalid analysis file: support ${analysis.bcGroups[0].id} holds 3 directions but has 1 value`,
    );
  });

  test("a value that is no finite number is refused", () => {
    const saved = editMeta(serializeAnalysis(analysis), (meta) => {
      meta.bcGroups[0].values = [0, "0.1", 0];
    });
    expect(() => parseAnalysisFile(saved)).toThrow(
      `Invalid analysis file: support ${analysis.bcGroups[0].id} has a value that is not a finite number`,
    );
  });
});
