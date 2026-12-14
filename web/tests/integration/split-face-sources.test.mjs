// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A split says which faces it left unchanged (KOF-628): split_geometry's
// faceSources gives, for each face of the split geometry, the old face it is,
// or 0 for a face the cut made or changed. The app keeps the supports and
// loads picked on those faces, so each one must be the same face, under the
// number the reloaded STEP file gives it.
//
// The part is a 300 × 50 × 10 mm block, cut across its length at x = 150.

import { describe, expect, test } from "bun:test";
import { prismStep } from "../../../examples/gallery/step-prism.mjs";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine } from "../support/wasm.mjs";
import { decodeCadFaceProperties } from "../../src/lib/cadFaceProperties.ts";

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

const X_CUT = { origin: [150, 0, 0], normal: [1, 0, 0] };

async function splitBlock(split) {
  const engine = await loadEngine();
  engine.tessellate_step(BLOCK, TESSELLATION_OPTIONS);
  const before = decodeCadFaceProperties(engine.cad_face_properties());
  const reply = engine.split_geometry(JSON.stringify({ ...X_CUT, ...split }));
  engine.tessellate_step(reply.bytes, TESSELLATION_OPTIONS);
  const after = decodeCadFaceProperties(engine.cad_face_properties());
  return { before, after, sources: Array.from(reply.faceSources) };
}

// Two faces are the same face: same surface, area and direction.
function expectSameFace(after, before) {
  expect(after.kind).toBe(before.kind);
  expect(after.area).toBeCloseTo(before.area, 6);
  if (after.kind === "plane")
    for (let k = 0; k < 3; k++)
      expect(after.normal[k]).toBeCloseTo(before.normal[k], 9);
}

describe("split_geometry's faceSources (KOF-628)", () => {
  test("a body split keeps the two end faces and changes the rest", async () => {
    const { before, after, sources } = await splitBlock({
      mode: "bodies",
      bodyIds: [1],
    });
    expect(sources).toHaveLength(after.length);
    const kept = sources.filter((old) => old !== 0);
    // The ends at x = 0 and x = 300; the four long faces are cut in two.
    expect(kept).toHaveLength(2);
    for (const old of kept) {
      const face = before[old - 1];
      expect(face.kind).toBe("plane");
      expect(Math.abs(face.normal[0])).toBeCloseTo(1, 9);
    }
    sources.forEach((old, j) => {
      if (old !== 0) expectSameFace(after[j], before[old - 1]);
    });
  });

  test("a face split keeps the faces it does not cut, and not the cut one", async () => {
    const engine = await loadEngine();
    engine.tessellate_step(BLOCK, TESSELLATION_OPTIONS);
    const faces = decodeCadFaceProperties(engine.cad_face_properties());
    // The top face, z = 10.
    const top =
      faces.findIndex((face) => face.kind === "plane" && face.normal[2] > 0.5) +
      1;
    const { before, after, sources } = await splitBlock({
      mode: "faces",
      faceIds: [top],
    });
    expect(sources).not.toContain(top);
    // The bottom face and the two ends share no edge with the cut.
    expect(sources.filter((old) => old !== 0).length).toBeGreaterThanOrEqual(3);
    sources.forEach((old, j) => {
      if (old !== 0) expectSameFace(after[j], before[old - 1]);
    });
  });
});
