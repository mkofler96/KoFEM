// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What is loaded, as the pre-flight checks and the status bar say it
// (KOF-628): the loads by what they act on — faces, edges or points — so an
// edge or point load is not called a face load.

import { expect, test } from "bun:test";
import { loadCounts, loadsSummary } from "../../src/lib/modelDisplay";

const entry = (geometry: "face" | "edge" | "point", nodeIds = [1, 2, 3]) => ({
  id: 1,
  label: "x",
  nodeIds,
  geometry,
});
const load = (...faces: ReturnType<typeof entry>[]) => ({
  id: 1,
  name: "Load",
  dof: 1,
  totalForce: 1,
  kind: "force" as const,
  faces,
});

test("face, edge and point loads are counted apart", () => {
  expect(
    loadCounts(
      [
        load(entry("face")),
        load(entry("face"), entry("face")),
        load(entry("edge")),
        load(entry("point", [7])),
      ],
      [],
    ),
  ).toEqual({ face: 2, edge: 1, point: 1 });
});

test("a load on a coupling's reference point is a point load", () => {
  expect(
    loadCounts(
      [load({ id: 2, label: "RP", nodeIds: [900], geometry: "face" })],
      [{ refNodeId: 900 }],
    ),
  ).toEqual({ face: 0, edge: 0, point: 1 });
});

test("a load with nothing to apply to (it waits for a suppressed body) is not counted", () => {
  expect(loadCounts([load()], [])).toEqual({ face: 0, edge: 0, point: 0 });
});

test("the summary names each kind", () => {
  expect(loadsSummary({ face: 1, edge: 2, point: 1 })).toBe(
    "Loads applied · 1 face load · 2 edge loads · 1 point load",
  );
});
