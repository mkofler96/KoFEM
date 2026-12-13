// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A result is shown only for the model it was computed from: changing a
// material clears the static solve (KOF-615), and changing a load clears the
// topology optimization (KOF-616).

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { gotoExample } from "./fixtures/app";
import { saveReport } from "./fixtures/report";
import { openTree } from "./fixtures/tree";

async function solve(page: Page): Promise<void> {
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

async function editMaterial(
  page: Page,
  label: string,
  value: string,
): Promise<void> {
  await page.getByTestId("tree-material-1").click();
  await page
    .locator("div", { has: page.getByText(label, { exact: true }) })
    .last()
    .locator("input")
    .fill(value);
  await page.getByRole("button", { name: "Save", exact: true }).click();
}

async function maxDisplacement(page: Page): Promise<number> {
  await page.getByTestId("tree-plot-1").click();
  const max = page.getByTestId("probe-value-max");
  await expect(max).toBeVisible();
  return Number(await max.getAttribute("data-value"));
}

test("a changed Young's modulus clears the solve, a new name does not @pipeline", async ({
  page,
  browser,
}) => {
  await gotoExample(page, "cantilever-beam");
  await solve(page);
  const solved = await maxDisplacement(page);

  // A name is not in the solve: the result stays, and the report still names
  // the material as it was solved.
  await editMaterial(page, "Name", "Renamed after the solve");
  expect(await maxDisplacement(page)).toBe(solved);
  const { report } = await saveReport(page, browser);
  const body = report.getByTestId("report-body-1");
  await expect(body).toContainText(/210\D?000/);
  await expect(body).not.toContainText("Renamed after the solve");

  await editMaterial(page, "E (MPa)", "70000");
  await page.getByTestId("tree-plot-1").click();
  await expect(page.getByText(/^No results/)).toBeVisible();
  await expect(page.getByTestId("colorbar")).toHaveCount(0);

  // A third of the stiffness deflects three times as far.
  await openTree(page, "static");
  await solve(page);
  expect((await maxDisplacement(page)) / solved).toBeCloseTo(3, 3);
});

test("a changed load clears the optimized design @pipeline", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await openTree(page, "topopt");
  await page.getByLabel("Filter r_min").fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("8");
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Run summary")).toBeVisible();

  await page.getByTestId("tree-load-1").click();
  const form = page.getByTestId("load-edit-form");
  await form.locator("input").nth(1).fill("-50000");
  await form.getByRole("button", { name: "Save" }).click();

  await page.getByTestId("tree-plot-1").click();
  await expect(page.getByText(/^No density/)).toBeVisible();
  await expect(page.getByText("Run summary")).toHaveCount(0);
  await expect(page.getByTestId("density-colorbar")).toHaveCount(0);
});
