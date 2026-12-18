// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The node count the app shows is the one each example's page states
// (KOF-634): every node the solve has unknowns at, so a quadratic mesh counts
// its edge, face and centre nodes, not only the corners the mesher returns.
// Each example is opened from its published .vtu, as the app opens it.

import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { loadFem } from "../support/wasm.mjs";
import "../support/browser-globals.mjs";

const { parseAnalysisFile } = await import("../../src/lib/analysisFile.ts");
const { meshNodeCount } = await import("../../src/lib/meshStatistics.ts");

beforeAll(async () => {
  await loadFem();
});

const published = JSON.parse(
  readFileSync(
    new URL("../../public/examples/results.json", import.meta.url),
    "utf8",
  ),
);
const site = new URL("../../../examples/gallery/site/", import.meta.url);
const dataset = new URL("../../../examples/dataset/site/", import.meta.url);
const showcases = new URL(
  "../../../examples/gallery/showcase/",
  import.meta.url,
);

describe("the app counts the nodes an example page states", () => {
  const cases = published.cases.filter((c) =>
    existsSync(new URL(`${c.id}.vtu`, site)),
  );

  test("the published examples include quadratic meshes", () => {
    expect(cases.filter((c) => c.mesh.order === 2).length).toBeGreaterThan(0);
  });

  for (const { id, mesh } of cases)
    test(`${id} (order ${mesh.order}, ${mesh.elementType})`, () => {
      const state = parseAnalysisFile(
        readFileSync(new URL(`${id}.vtu`, site), "utf8"),
      );
      expect(meshNodeCount(state.nodes, state.elements, mesh.order)).toBe(
        mesh.nodes,
      );
    });

  // The case the issue reports: its page said 21,839 nodes, the app 3,137.
  // Its files are in the example dataset (just fetch-dataset).
  test("angle-bracket, the dataset showcase meshed with quadratic tetrahedra", () => {
    const record = JSON.parse(
      readFileSync(new URL("angle-bracket.json", showcases), "utf8"),
    );
    const state = parseAnalysisFile(
      readFileSync(new URL("angle-bracket.vtu", dataset), "utf8"),
    );
    expect(state.elementOrder).toBe(2);
    expect(meshNodeCount(state.nodes, state.elements, state.elementOrder)).toBe(
      record.mesh.nodes,
    );
  });
});
