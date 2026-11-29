// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A body a split already cut into regions is split again as a whole (KOF-518):
// the app lists all of the body's regions, and the plane cuts the ones it
// crosses. A plane that crosses none of them is an error, never a no-op.
//
// The part is a 300 × 50 × 10 mm block, cut into two regions at x = 150 first.

import { describe, expect, test } from "bun:test";
import { prismStep } from "../../../examples/gallery/step-prism.mjs";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine } from "../support/wasm.mjs";

const BLOCK = new TextEncoder().encode(
  prismStep(
    [
      [0, 0],
      [300, 0],
      [300, 50],
      [0, 50],
    ],
    10,
    "block",
  ),
);

function split(engine, axis, position, bodyIds) {
  const normal = [0, 0, 0];
  normal["xyz".indexOf(axis)] = 1;
  return engine.split_geometry(
    JSON.stringify({
      mode: "bodies",
      origin: normal.map((n) => n * position),
      normal,
      bodyIds,
    }),
  );
}

// The message of what `call` throws: a C++ exception through the engine's
// getExceptionMessage, a JavaScript error as it is.
function refusalOf(engine, call) {
  try {
    call();
  } catch (error) {
    if (error instanceof Error) return error.message;
    return String(engine.getExceptionMessage(error));
  }
  return null;
}

// A new engine holding the block cut into two regions at x = 150.
async function twoRegions() {
  const engine = await loadEngine();
  engine.tessellate_step(BLOCK, TESSELLATION_OPTIONS);
  const { bytes } = split(engine, "x", 150, [1]);
  expect(engine.tessellate_step(bytes, TESSELLATION_OPTIONS).bodyCount).toBe(2);
  return engine;
}

describe("splitting a body of several regions", () => {
  test("a plane across both regions cuts each of them", async () => {
    const engine = await twoRegions();
    const { bytes, bodySources } = split(engine, "y", 25, [1, 2]);
    expect(Array.from(bodySources)).toEqual([1, 1, 2, 2]);
    expect(engine.tessellate_step(bytes, TESSELLATION_OPTIONS).bodyCount).toBe(
      4,
    );
  });

  test("a plane across one region cuts that one and leaves the other", async () => {
    const engine = await twoRegions();
    const { bytes, bodySources } = split(engine, "x", 75, [1, 2]);
    // Which half of the first cut is region 1 is the splitter's choice; one of
    // the two is cut in two, the other kept whole.
    const sources = Array.from(bodySources);
    expect(sources).toHaveLength(3);
    expect(new Set(sources)).toEqual(new Set([1, 2]));
    expect(engine.tessellate_step(bytes, TESSELLATION_OPTIONS).bodyCount).toBe(
      3,
    );
  });

  test("a plane that crosses none of the regions names that", async () => {
    const engine = await twoRegions();
    expect(refusalOf(engine, () => split(engine, "x", 400, [1, 2]))).toContain(
      "None of the bodies to split is crossed by the plane x = 400 mm",
    );
  });

  test("a single body the plane misses is still named", async () => {
    const engine = await twoRegions();
    expect(refusalOf(engine, () => split(engine, "x", 400, [1]))).toContain(
      "Body 1 is not crossed by the plane x = 400 mm",
    );
  });
});
