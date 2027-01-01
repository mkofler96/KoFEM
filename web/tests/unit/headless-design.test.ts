// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import type { DensityResult, ModelState } from "../../src/store/modelStore";

const { designNotes, summarizeDesign } =
  await import("../../src/headless/design");
const { useModelStore } = await import("../../src/store/modelStore");

const corners = [
  [0, 0, 0],
  [30, 0, 0],
  [0, 20, 0],
  [0, 0, 10],
];
const steel = { id: 1, name: "Steel", young: 210000, poisson: 0.3 };
const body = { id: 1, type: "PSOLID", materialId: 1 };
/** One tet of 1000 mm³. */
const model = {
  ...useModelStore.getState(),
  nodes: corners.map(([x, y, z], index) => ({ id: index + 1, x, y, z })),
  elements: [{ id: 1, type: "CTETRA", propertyId: 1, nodeIds: [1, 2, 3, 4] }],
  materials: [{ ...steel, density: 7e-9 }],
  properties: [body],
} as unknown as ModelState;
const last = { volume: 0.5, compliance: 2, objective: 2, max_change: 0 };
const design = {
  density: new Float64Array([0.5]),
  outcome: "converged",
  iterations: 1,
  history: [last],
  fullCompliance: 1,
} as unknown as DensityResult;

test("a design weighs what it keeps of each body", () => {
  expect(summarizeDesign(model, design).mass).toEqual({ kept: 3.5, full: 7 });
});

test("a body whose material is gone is an error, not a design without a mass", () => {
  expect(() =>
    summarizeDesign(
      { ...model, properties: [{ ...body, materialId: 9 }] },
      design,
    ),
  ).toThrow("body 1 has no material 9");
});

test("a load path that nothing checked is not left out", () => {
  expect(summarizeDesign(model, design).loadPathBroken).toBeNull();
  expect(designNotes(design)).toEqual([
    "Not checked: whether the design still joins the load to the supports.",
  ]);
  const checked = { ...design, loadPathBroken: false };
  expect(summarizeDesign(model, checked).loadPathBroken).toBe(false);
  expect(designNotes(checked)).toEqual([]);
});
