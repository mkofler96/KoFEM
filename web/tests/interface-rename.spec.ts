// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Renaming a body-to-body interface (KOF-627). An interface is named by its
// two bodies until the user names it in its panel, as a tie or a support is
// named. The name follows into the tree, the panel title and the report, and
// survives saving and reopening the analysis. A name is a label only: the
// solved result stands.

import fs from "fs";
import os from "os";
import path from "path";
import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp, importStep } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { saveReport } from "./fixtures/report";

const TWO_BOXES = path.resolve("..", "test_files", "two_boxes.stp");

interface StoreState {
  interfaces: { id: number; name?: string }[] | null;
  nodes: { id: number; x: number }[];
  result: unknown;
  fitViewTrigger: number;
  createBcGroup(
    faces: { label: string; nodeIds: number[] }[],
    dofs: number[],
    values: number[],
  ): void;
  createLoadGroup(
    faces: { label: string; nodeIds: number[] }[],
    dof: number,
    totalForce: number,
  ): void;
}

const row = (page: Page) => page.getByTestId("tree-interface-1");

const names = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { __kofemStore: { getState(): StoreState } }
    ).__kofemStore
      .getState()
      .interfaces?.map((i) => i.name ?? null),
  );

async function rename(page: Page, name: string): Promise<void> {
  await row(page).click();
  await page.getByTestId("group-name").fill(name);
  await expect(row(page)).toContainText(name);
  await expect(page.getByTestId("panel-title")).toHaveText(name);
}

async function saveAndReopen(page: Page): Promise<void> {
  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "kofem-interface-name-")),
    "two-boxes.vtu",
  );
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save analysis" }).click();
  await (await download).saveAs(file);
  await gotoApp(page);
  await page.getByTestId("load-analysis-input").setInputFiles(file);
}

test("an interface renamed in its panel keeps the name in the tree and through save and reopen", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await expect(row(page)).toContainText("Body 1 ↔ Body 2");
  await rename(page, "Weld seam");

  await saveAndReopen(page);
  await expect(row(page)).toContainText("Weld seam");
  expect(await names(page)).toEqual(["Weld seam"]);
  await row(page).click();
  await expect(page.getByTestId("panel-title")).toHaveText("Weld seam");
  await expect(page.getByTestId("group-name")).toHaveValue("Weld seam");
});

test("a renamed interface keeps the result and is named in the report @pipeline", async ({
  page,
  browser,
}) => {
  await importStep(page, TWO_BOXES);
  const before = await page.evaluate(
    () =>
      (
        window as unknown as { __kofemStore: { getState(): StoreState } }
      ).__kofemStore.getState().fitViewTrigger,
  );
  await openTree(page, "add-mesh");
  await page
    .getByRole("button")
    .filter({ hasText: /generate mesh/i })
    .click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { __kofemStore: { getState(): StoreState } }
          ).__kofemStore.getState().fitViewTrigger,
      ),
    )
    .toBeGreaterThan(before);

  // Clamp the far end at the lowest x, pull the other end along x.
  await page.evaluate(() => {
    const store = (
      window as unknown as { __kofemStore: { getState(): StoreState } }
    ).__kofemStore.getState();
    const xs = store.nodes.map((n) => n.x);
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    const at = (x: number) =>
      store.nodes.filter((n) => Math.abs(n.x - x) < 1e-6).map((n) => n.id);
    store.createBcGroup(
      [{ label: "Face 1", nodeIds: at(lo) }],
      [0, 1, 2],
      [0, 0, 0],
    );
    store.createLoadGroup([{ label: "Face 2", nodeIds: at(hi) }], 0, 100);
  });
  await openTree(page, "static");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect(page.getByText(/Max \|u\|/)).toBeVisible();

  await rename(page, "Weld seam");
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __kofemStore: { getState(): StoreState } }
        ).__kofemStore.getState().result !== null,
    ),
  ).toBe(true);

  const { report } = await saveReport(page, browser);
  await expect(report.getByTestId("report-interface-1")).toHaveText(
    "Weld seam",
  );
});
