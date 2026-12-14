// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The element count the Mesh panel shows (KOF-618): the sizes it is for, and
// the count as text. The count itself is tested in
// tests/integration/mesh-estimate.test.mjs.

import { describe, expect, test } from "bun:test";
import { estimateSizes, formatEstimate } from "../../src/lib/meshEstimate.ts";
import { parseMeshSizes } from "../../src/lib/volumeMesh.ts";
import type { Property } from "../../src/store/geometrySlice.ts";

describe("the count as text", () => {
  test.each([
    [523, "520"],
    [12_345, "12K"],
    [1_234_567, "1.2M"],
    [478_000_000, "480M"],
    [32_000_000_000, "32B"],
  ])("%d reads %s", (n, text) => {
    expect(formatEstimate(n, "en-US")).toBe(text);
  });

  test("in the user's language", () => {
    expect(formatEstimate(478_000_000, "de-DE")).toBe("480\u00a0Mio.");
  });
});

describe("the sizes the count is for", () => {
  const body = (id: number, maxElementSize?: string): Property => ({
    id,
    materialId: 1,
    ...(maxElementSize === undefined ? {} : { maxElementSize }),
  });

  // The min size stops Netgen refining at short edges and small fillets, so
  // the count depends on it (KOF-630).
  test("are the max, min, region and face sizes as typed", () => {
    expect(
      estimateSizes(
        "10",
        "0.5",
        [body(1), body(2, " 2.5 "), body(3, "")],
        [{ faceIds: [4, 7], size: "0.5" }],
      ),
    ).toEqual({
      max: 10,
      min: 0.5,
      regions: { 2: 2.5 },
      faces: { 4: 0.5, 7: 0.5 },
    });
  });

  // Whatever meshing would refuse has no count; the Mesh button says why.
  test.each([
    ["a max that is not a size", "abc", [], []],
    ["a zero max", "0", [], []],
    ["a region size that is not a size", "10", [body(1, "-3")], []],
    ["a face size that is not a size", "10", [], [{ faceIds: [1], size: "" }]],
    ["a face size with a unit", "10", [], [{ faceIds: [1], size: "2 mm" }]],
  ] as const)("are none for %s", (_, max, bodies, faces) => {
    const properties = [...bodies];
    const faceSizes = faces.map((f) => ({ ...f, faceIds: [...f.faceIds] }));
    expect(estimateSizes(max, "0", properties, faceSizes)).toBeNull();
    expect(() => parseMeshSizes(max, "0", properties, faceSizes)).toThrow();
  });

  // Meshing refuses a region or face size below the min size; so does the
  // estimate, which would otherwise sample a face at a size Netgen never
  // gets (KOF-630).
  test("are none for a region or face size below the min", () => {
    expect(estimateSizes("10", "1", [body(1, "0.5")], [])).toBeNull();
    expect(
      estimateSizes("10", "1", [], [{ faceIds: [1], size: "0.001" }]),
    ).toBeNull();
    expect(() =>
      parseMeshSizes("10", "1", [], [{ faceIds: [1], size: "0.001" }]),
    ).toThrow();
  });

  test.each([
    ["a min that is not a size", "x"],
    ["a negative min", "-1"],
    ["a min above the max", "20"],
  ])("are none for %s", (_, min) => {
    expect(estimateSizes("10", min, [], [])).toBeNull();
    expect(() => parseMeshSizes("10", min, [], [])).toThrow();
  });
});
