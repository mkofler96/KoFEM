// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The thin-wall check on the tied thick-walled cylinder (KOF-630). The
// validated example is within 1 % of Lamé with linear elements, yet both of
// its rings were flagged "results may be far too stiff": the check took the
// 10 mm between the end faces of the plane-strain slice for a wall. Those
// faces are held in z, so the slice cannot bend through them, and the check
// now says nothing. Without the supports it still finds the walls.

import { beforeAll, expect, test } from "bun:test";
import { thinWallFindings } from "../../src/lib/solve/thinWall.ts";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import tiedCylinder from "../../../examples/validation/cases/tie-lame-cylinder.mjs";
import { loadFem } from "../support/wasm.mjs";

let build;
beforeAll(async () => {
  await loadFem();
  build = await buildFromRecipe(tiedCylinder.id, tiedCylinder.recipe);
});

const check = (constraints) =>
  thinWallFindings({
    nodes: build.nodes,
    elements: build.elements,
    properties: build.properties,
    surfaceTriangles: build.surfaceTriangles,
    surfaceFaceIds: build.surfaceFaceIds,
    elementOrder: 1,
    constraints,
  });

// The supports as the solve took them.
const supports = () => build.solvePayload.constraints;

test("the tied thick-walled cylinder has no wall too thin for linear elements", () => {
  expect(supports().length).toBeGreaterThan(0);
  expect(check(supports())).toEqual([]);
});

test("without its supports, the end faces would count as walls", () => {
  const found = check([]);
  expect(found.map((finding) => finding.bodyId).sort()).toEqual([1, 2]);
  for (const finding of found) expect(finding.thickness).toBeCloseTo(10, 6);
});
