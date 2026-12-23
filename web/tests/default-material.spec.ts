// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A fresh model's default steel (KOF-562) carries α and a yield strength: a
// temperature change on it solves without the user typing either, and Results
// give the safety factor against 235 MPa. The Materials panel tags the steel
// values as defaults to check.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";
import { addBoundary, openTree } from "./fixtures/tree";

const HEX_OF_BITS = [0, 1, 3, 2, 4, 5, 7, 6];

// A bar of five 10 mm hexahedra along x (cross-section 10 × 10 mm), in N · mm.
function hexBar() {
  const id = (i: number, j: number, k: number) => 1 + i + 6 * (j + 2 * k);
  const nodes = [];
  for (let k = 0; k < 2; k++)
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < 6; i++)
        nodes.push({ id: id(i, j, k), x: 10 * i, y: 10 * j, z: 10 * k });
  const elements = [];
  for (let i = 0; i < 5; i++) {
    const hex = new Array<number>(8);
    HEX_OF_BITS.forEach((slot, bits) => {
      hex[slot] = id(i + (bits & 1), (bits >> 1) & 1, bits >> 2);
    });
    elements.push({
      id: i + 1,
      type: "CHEXA" as const,
      nodeIds: hex,
      propertyId: 1,
    });
  }
  const onPlane = (x: number) =>
    nodes.filter((node) => node.x === x).map((node) => node.id);
  return { nodes, elements, clamped: onPlane(0), pulled: onPlane(50) };
}

// The bar on a fresh model: its mesh, a clamp at x = 0 and 10 kN along x at
// x = 50, set in the store. The material is left as the new model made it.
async function freshBar(page: Page): Promise<void> {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.evaluate((model) => {
    type FaceArg = { label: string; nodeIds: number[] };
    const store = (
      window as unknown as {
        __kofemStore: {
          setState(s: object): void;
          getState(): {
            createBcGroup(
              faces: FaceArg[],
              dofs: number[],
              values: number[],
            ): void;
            createLoadGroup(faces: FaceArg[], dof: number, total: number): void;
          };
        };
      }
    ).__kofemStore;
    store.setState({ nodes: model.nodes, elements: model.elements });
    const state = store.getState();
    state.createBcGroup(
      [{ label: "Face 1", nodeIds: model.clamped }],
      [0, 1, 2],
      [0, 0, 0],
    );
    state.createLoadGroup(
      [{ label: "Face 2", nodeIds: model.pulled }],
      0,
      10000,
    );
  }, hexBar());
}

async function readNumber(page: Page, testId: string): Promise<number> {
  const value = page.getByTestId(testId);
  await expect(value).toHaveAttribute("data-value", /\d/);
  return Number(await value.getAttribute("data-value"));
}

test("a fresh model's steel takes a temperature change and gives a safety factor", async ({
  page,
}) => {
  await freshBar(page);
  await addBoundary(page, "temperature");
  await page.getByTestId("temperature-formula").fill("50");
  await page.getByTestId("temperature-apply").click();
  await expect(page.getByTestId("tree-temperature-1")).toBeVisible();

  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();

  // The free end, where Ux is largest, moves by the load's P·L/(E·A) = 0.024 mm plus the heating's
  // α·ΔT·L = 12e-6 · 50 · 50 = 0.030 mm; without α it would be the load alone.
  await page.getByTestId("plot-field").selectOption("Ux");
  const tip = await readNumber(page, "probe-value-max");
  expect(tip).toBeGreaterThan(0.05);
  expect(tip).toBeLessThan(0.06);

  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  const p99 = await readNumber(page, "percentile-value-99");
  const onP99 = await readNumber(page, "safety-factor-p99-model");
  expect(onP99).toBeCloseTo(235 / p99, 6);
});

test("the Materials panel tags the steel defaults to check", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page.getByTestId("tree-material-1").click();
  await expect(page.getByTestId("material-expansion")).toHaveValue("0.000012");
  await expect(page.getByTestId("material-yield")).toHaveValue("235");
  await expect(page.getByTestId("material-defaults-tag")).toBeVisible();
  // A value of the user's own is no longer a default.
  await page.getByTestId("material-yield").fill("355");
  await expect(page.getByTestId("material-defaults-tag")).toHaveCount(0);
});
