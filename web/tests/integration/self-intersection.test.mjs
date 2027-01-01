// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A solid whose own faces run through each other (KOF-669) cannot be meshed at
// any element size. generate_fem_mesh must tell it apart from a sound part
// whose surface mesh is too coarse for a thin wall, which a smaller size
// fixes, and must not leave such a body out of the mesh of the others.
//
// The fixtures are valid closed shells, written for this test:
//   self_intersecting_pocket  40 × 30 × 20 mm block, a 12 × 12 mm pocket in its
//                             top 24 mm deep, so 4 mm out of the bottom
//   self_intersecting_bend    Ø10 mm bar bent 90° at a radius of 4 mm, less
//                             than its own 5 mm
//   self_intersecting_beside_solid  the block with the pocket, listed after a
//                             sound 20 × 30 × 20 mm block 20 mm beside it
//   eccentric_tube            sound: Ø40 mm, 40 mm long, wall 0.5 to 1.5 mm

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  NETGEN_OPTIONS,
  TESSELLATION_OPTIONS,
} from "../../src/lib/engineOptions.ts";
import { loadEngine } from "../support/wasm.mjs";

async function mesh(name, size) {
  const engine = await loadEngine();
  const bytes = readFileSync(
    new URL(`../../../test_files/${name}.step`, import.meta.url),
  );
  engine.tessellate_step(
    new Uint8Array(bytes),
    JSON.stringify({ ...TESSELLATION_OPTIONS, format: "step" }),
  );
  return engine.generate_fem_mesh(
    JSON.stringify({
      ...NETGEN_OPTIONS,
      max_element_size: size,
      min_element_size: size / 10,
    }),
  );
}

const kinds = ({ overlaps }) => overlaps?.map(({ kind }) => kind);

describe("a part that runs into itself", () => {
  test.each([8, 3])("a pocket through the bottom at %p mm", async (size) => {
    const reply = await mesh("self_intersecting_pocket", size);
    expect(kinds(reply)).toEqual(["self-intersection"]);
    // The bottom is face 2; the pocket's walls and floor are 7 to 11.
    expect(Array.from(reply.overlaps[0].faceIds)).toContain(2);
  });

  test("a bar bent tighter than its radius", async () => {
    const reply = await mesh("self_intersecting_bend", 4);
    expect(kinds(reply)).toEqual(["self-intersection"]);
  });

  test("is reported beside a sound body, not left out of the mesh", async () => {
    const reply = await mesh("self_intersecting_beside_solid", 4);
    expect(kinds(reply)).toEqual(["self-intersection"]);
    expect(reply.overlaps[0].bodyId).toBe(2);
  });
});

describe("a sound part with a thin wall", () => {
  test("overlaps only in a mesh too coarse for the wall", async () => {
    const coarse = await mesh("eccentric_tube", 12);
    expect(kinds(coarse)).toEqual(["surface"]);
    const fine = await mesh("eccentric_tube", 2);
    expect(fine.tetrahedra.length).toBeGreaterThan(0);
  });
});
