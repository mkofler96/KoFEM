// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Load cases (KOF-685): added from Boundary conditions, each with its own
// loads on the same supports, solved in one run and picked in Results, and
// weighted in an optimization. A model with one case names none.

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";
import { saveReport } from "./fixtures/report";
import { openTree } from "./fixtures/tree";

interface Load {
  id: number;
  name: string;
  faces: object[];
}

type Store = {
  getState(): {
    loadGroups: Load[];
    result: { displacements: Float64Array } | null;
    createLoadGroup(
      faces: object[],
      dof: number,
      totalForce: number,
      kind: string,
      components: number[],
      name: string,
    ): void;
  };
};

const solveButton = (page: Page) =>
  page.getByRole("button", { name: "▶  Run static solve" });
const caseRow = (page: Page, id: number) =>
  page.getByTestId(`tree-loadCase-${id}`);
const casePicker = (page: Page) =>
  page.getByLabel("Load case", { exact: true });

/** The bar pulled along x in case 1, and across it in case 2. */
async function openTwoCases(page: Page) {
  await gotoExample(page, "axial-bar");
  await page.getByTestId("tree-add-boundary").click();
  await page.getByTestId("add-boundary-loadCase").click();
  await expect(page.getByTestId("panel-title")).toHaveText("Load case 2");
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const { loadGroups, createLoadGroup } = store.getState();
    createLoadGroup(loadGroups[0].faces, 0, 0, "force", [0, 0, 100], "Side");
  });
}

const largest = (page: Page) =>
  page.evaluate(() => {
    const { result } = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return result === null
      ? null
      : result.displacements.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  });

test("a model with one case names none", async ({ page }) => {
  await gotoExample(page, "axial-bar");
  await expect(page.locator('[data-testid^="tree-loadCase-"]')).toHaveCount(0);
  await openTree(page, "static");
  await expect(solveButton(page)).toBeEnabled();
});

test("the tree lists the cases, with the loads of the shown one", async ({
  page,
}) => {
  await openTwoCases(page);
  const [pull, side] = await page.evaluate(() =>
    (window as unknown as { __kofemStore: Store }).__kofemStore
      .getState()
      .loadGroups.map(({ id }) => id),
  );
  await expect(page.getByTestId(`tree-load-${side}`)).toBeVisible();
  await expect(page.getByTestId(`tree-load-${pull}`)).toHaveCount(0);

  await caseRow(page, 1).click();
  await expect(page.getByTestId(`tree-load-${pull}`)).toBeVisible();
  await expect(page.getByTestId(`tree-load-${side}`)).toHaveCount(0);

  // The first load also acts in case 2; "Side" acts there only.
  await caseRow(page, 2).click();
  const inCase = (id: number) => page.getByTestId(`load-in-case-${id}`);
  await expect(inCase(side)).toBeChecked();
  await expect(inCase(side)).toBeDisabled();
  await inCase(pull).check();
  await expect(page.getByTestId(`tree-load-${pull}`)).toBeVisible();

  await page.getByTestId("group-name").fill("Braking");
  await expect(caseRow(page, 2)).toHaveText("Braking");

  // Its own load goes with it, and the model has one case again.
  await caseRow(page, 2).hover();
  await page.getByTestId("tree-delete-loadCase-2").click();
  const dialog = page.getByRole("dialog", { name: /^Delete / });
  await expect(dialog).toContainText("Side");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator('[data-testid^="tree-loadCase-"]')).toHaveCount(0);
  await expect(page.getByTestId(`tree-load-${pull}`)).toBeVisible();
  await expect(page.getByTestId(`tree-load-${side}`)).toHaveCount(0);
});

test("a case without a load stops the solve and is named", async ({ page }) => {
  await gotoExample(page, "axial-bar");
  await page.getByTestId("tree-add-boundary").click();
  await page.getByTestId("add-boundary-loadCase").click();
  await openTree(page, "static");
  await expect(solveButton(page)).toBeDisabled();
  await expect(
    page.getByText("Load case 2: No loads, prescribed displacement"),
  ).toBeVisible();
});

test("one solve gives every case's result, and the file keeps them @pipeline", async ({
  page,
}) => {
  await openTwoCases(page);
  await openTree(page, "static");
  await solveButton(page).click();
  await expect(casePicker(page)).toHaveValue("2");
  const side = await largest(page);
  await casePicker(page).selectOption({ label: "Load case 1" });
  const pull = await largest(page);
  if (side === null || pull === null) throw new Error("a case has no result");
  expect(side).not.toBeCloseTo(pull, 6);

  // The report is about the shown case, and sets both beside each other.
  const report = await saveReport(page);
  await expect(report.getByTestId("report-load-case-shown")).toHaveText(
    "Load case 1",
  );
  await expect(
    report.getByRole("row").filter({
      has: report.getByTestId("report-load-case-2"),
    }),
  ).toContainText("MPa");
  await report.close();

  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save analysis" }).click();
  const file = await (await saved).path();
  await gotoExample(page, "cantilever-beam");
  await page.getByTestId("load-analysis-input").setInputFiles({
    name: "cases.vtu",
    mimeType: "application/xml",
    buffer: readFileSync(file),
  });
  await expect(casePicker(page)).toHaveValue("1");
  expect(await largest(page)).toBeCloseTo(pull, 12);
  await casePicker(page).selectOption("2");
  expect(await largest(page)).toBeCloseTo(side, 12);
});

test("an optimization weighs the cases and refuses a wrong weight", async ({
  page,
}) => {
  await openTwoCases(page);
  await openTree(page, "topopt");
  const panel = page.getByTestId("optimize-panel");
  const weight = panel.getByLabel("Load case 2");
  const run = panel.getByRole("button", { name: "Run optimization" });
  await expect(weight).toHaveValue("1");
  await expect(run).toBeEnabled();
  await weight.fill("0");
  await expect(run).toBeDisabled();
  await expect(weight).toHaveAttribute("aria-invalid", "true");
  await weight.fill("2.5");
  await expect(run).toBeEnabled();
  // Minimum volume limits every case: nothing is weighed.
  await panel.getByRole("button", { name: "Min volume" }).click();
  await expect(weight).toHaveCount(0);
});
