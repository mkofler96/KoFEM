// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Load cases (KOF-685): added from Studies, each with its own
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
    nodes: object[];
    elements: object[];
    setResult(result: {
      displacements: Float64Array;
      vonMises: Float64Array;
    }): void;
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
  await page.getByTestId("tree-add-studies").click();
  await page.getByTestId("add-loadCase").click();
  await expect(page.getByTestId("panel-title")).toHaveText("Load case 2");
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const { loadGroups, createLoadGroup } = store.getState();
    createLoadGroup(loadGroups[0].faces, 0, 0, "force", [0, 0, 100], "Side");
  });
}

const loadIds = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __kofemStore: Store }).__kofemStore
      .getState()
      .loadGroups.map(({ id }) => id),
  );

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

test("the tree lists every load as before, and the cases under Studies", async ({
  page,
}) => {
  await openTwoCases(page);
  const [pull, side] = await loadIds(page);
  for (const id of [pull, side])
    await expect(page.getByTestId(`tree-load-${id}`)).toBeVisible();
  // Collapsing Studies hides the cases, and not the loads.
  await expect(caseRow(page, 1)).toBeVisible();
  await page.getByRole("button", { name: "Studies" }).click();
  for (const id of [1, 2]) await expect(caseRow(page, id)).toHaveCount(0);
  await expect(page.getByTestId(`tree-load-${pull}`)).toBeVisible();
});

test("a load's form has a checkbox for each case it can apply in", async ({
  page,
}) => {
  await openTwoCases(page);
  const [pull] = await loadIds(page);
  await page.getByTestId(`tree-load-${pull}`).click();
  const box = (name: string) => page.getByRole("checkbox", { name });
  await expect(box("Load case 1")).toBeChecked();
  // A load acts in at least one case.
  await expect(box("Load case 1")).toBeDisabled();
  await expect(box("Load case 2")).not.toBeChecked();
  await box("Load case 2").check();
  await box("Load case 1").uncheck();
  await expect(box("Load case 2")).toBeChecked();
  await expect(box("Load case 2")).toBeDisabled();
});

test("a case's form has a checkbox for each load", async ({ page }) => {
  await openTwoCases(page);
  const [pull, side] = await loadIds(page);
  await caseRow(page, 2).click();
  const inCase = (id: number) => page.getByTestId(`load-in-case-${id}`);
  await expect(inCase(side)).toBeChecked();
  await expect(inCase(side)).toBeDisabled();
  await inCase(pull).check();
  await expect(inCase(pull)).toBeChecked();
});

// Study 2 and load case 2 are different rows.
test("a case opens its own form beside a study of the same number", async ({
  page,
}) => {
  await openTwoCases(page);
  await openTree(page, "topopt");
  await expect(page.getByTestId("optimize-panel")).toBeVisible();
  await caseRow(page, 2).click();
  await expect(page.getByTestId("optimize-panel")).toHaveCount(0);
  await expect(page.getByTestId("group-name")).toHaveValue("Load case 2");
});

test("a case is renamed and deleted, with the load that acts in it only", async ({
  page,
}) => {
  await openTwoCases(page);
  const [pull, side] = await loadIds(page);
  await caseRow(page, 2).click();
  await page.getByTestId("group-name").fill("Braking");
  await expect(caseRow(page, 2)).toHaveText("Braking");

  await caseRow(page, 2).hover();
  await page.getByTestId("tree-delete-loadCase-2").click();
  const dialog = page.getByRole("dialog", { name: /^Delete / });
  await expect(dialog).toContainText("Side");
  await dialog.getByRole("button", { name: "Delete" }).click();
  // The model has one case again, and names none.
  await expect(page.locator('[data-testid^="tree-loadCase-"]')).toHaveCount(0);
  await expect(page.getByTestId(`tree-load-${pull}`)).toBeVisible();
  await expect(page.getByTestId(`tree-load-${side}`)).toHaveCount(0);
  await page.getByTestId(`tree-load-${pull}`).click();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
});

test("a case without a load stops the solve and is named", async ({ page }) => {
  await gotoExample(page, "axial-bar");
  await page.getByTestId("tree-add-studies").click();
  await page.getByTestId("add-loadCase").click();
  await openTree(page, "static");
  await expect(solveButton(page)).toBeDisabled();
  await expect(
    page.getByText("Load case 2: No loads, prescribed displacement"),
  ).toBeVisible();
});

test("one solve gives every case's result, and the file keeps them @pipeline", async ({
  page,
  browser,
}) => {
  await openTwoCases(page);
  await openTree(page, "static");
  const lines: string[] = [];
  page.on("console", (message) => lines.push(message.text()));
  await solveButton(page).click();
  await expect(casePicker(page)).toHaveValue("2");
  // The cases share the stiffness; each is a CG run on it.
  const said = (what: string) => lines.filter((l) => l.includes(what)).length;
  expect(said("stiffness entries assembled")).toBe(1);
  expect(said("CG converged")).toBe(2);
  const side = await largest(page);
  await casePicker(page).selectOption({ label: "Load case 1" });
  const pull = await largest(page);
  if (side === null || pull === null) throw new Error("a case has no result");
  expect(side).not.toBeCloseTo(pull, 6);

  // The report is about the shown case, and sets both beside each other.
  const { report } = await saveReport(page, browser);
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

// A refinement study solves the shown case only.
test("a case without a result cannot be picked in Results", async ({
  page,
}) => {
  await openTwoCases(page);
  await page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    const { nodes, elements, setResult } = store.getState();
    setResult({
      displacements: new Float64Array(3 * nodes.length).fill(0.1),
      vonMises: new Float64Array(elements.length).fill(1),
    });
  });
  await page.locator('[data-testid^="tree-plot-"]').click();
  await expect(casePicker(page)).toHaveValue("2");
  await expect(
    casePicker(page).getByRole("option", { name: "Load case 1" }),
  ).toBeDisabled();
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
