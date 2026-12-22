// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import occtImport from "occt-import-js";
import { readModel } from "../../src/community/readModel";

const step = (name: string) =>
  new Uint8Array(readFileSync(`../test_files/${name}`));

test("a STEP assembly gives one body per solid, with its triangles", async () => {
  const bodies = readModel(
    step("fin_two_parts.step"),
    "step",
    await occtImport(),
  );
  expect(bodies.length).toBe(2);
  for (const body of bodies) {
    expect(body.name).not.toBe("");
    expect(body.positions.length % 3).toBe(0);
    expect(body.indices?.length).toBeGreaterThan(0);
  }
});

test("a file that is not STEP is an error, not an empty view", async () => {
  const occt = await occtImport();
  const bytes = new TextEncoder().encode("ISO-10303-21; nothing");
  expect(() => readModel(bytes, "step", occt)).toThrow();
});

test("an ASCII STL gives one body without a name", () => {
  const facet =
    "facet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\n";
  const [body] = readModel(
    new TextEncoder().encode(`solid x\n${facet}endsolid x\n`),
    "stl",
    null,
  );
  expect(body.name).toBeNull();
  expect([...body.positions]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
});
