// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp } from "./fixtures/app";

// The solver opens on a start screen (KOF-529): the logo, then the tutorial,
// chosen examples and a tile for a new empty analysis, which alone opens the
// import panel.

const TILES = [
  "Tutorial",
  "Cantilever beam under tip load",
  "Plate with a hole",
  "Scordelis–Lo roof",
  "MBB beam, topology optimization",
  "New empty analysis",
];

function startScreen(page: Page) {
  return page.getByTestId("start-screen");
}

function nodeCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { nodes: unknown[] } };
        }
      ).__kofemStore.getState().nodes.length,
  );
}

test("the solver opens on the start screen, without the import panel", async ({
  page,
}) => {
  await gotoApp(page);
  await expect(startScreen(page)).toBeVisible();
  await expect(
    startScreen(page).getByRole("img", { name: "KoFEM" }),
  ).toBeVisible();
  await expect(
    startScreen(page).getByRole("listitem").getByRole("button"),
  ).toHaveText(TILES);
  await expect(page.getByRole("button", { name: "Import STEP" })).toHaveCount(
    0,
  );
  await expect(page.getByTestId("panel-title")).toHaveCount(0);
});

test("New empty analysis opens the import panel", async ({ page }) => {
  await gotoApp(page);
  await startScreen(page)
    .getByRole("button", { name: "New empty analysis" })
    .click();
  await expect(startScreen(page)).toBeHidden();
  await expect(page.getByTestId("panel-title")).toHaveText("Add geometry");
  await expect(page.getByRole("button", { name: "Import STEP" })).toBeVisible();
});

test("an example tile opens that example", async ({ page }) => {
  await gotoApp(page);
  await startScreen(page)
    .getByRole("button", { name: "Cantilever beam under tip load" })
    .click();
  await expect.poll(() => nodeCount(page)).toBeGreaterThan(0);
  await expect(startScreen(page)).toBeHidden();
});

test("the Tutorial tile starts the guided sample", async ({ page }) => {
  await gotoApp(page);
  await startScreen(page).getByRole("button", { name: "Tutorial" }).click();
  await expect(startScreen(page)).toBeHidden();
  await expect(page.getByTestId("sample-guide")).toBeVisible();
});

test("a click in the model tree leaves the start screen", async ({ page }) => {
  await gotoApp(page);
  await expect(startScreen(page)).toBeVisible();
  await page.getByTestId("tree-add-geometry").click();
  await expect(startScreen(page)).toBeHidden();
  await expect(page.getByTestId("panel-title")).toHaveText("Add geometry");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("New empty analysis opens the import panel", async ({ page }) => {
    await page.goto("/app/");
    await expect(startScreen(page)).toBeVisible();
    await startScreen(page)
      .getByRole("button", { name: "New empty analysis" })
      .click();
    await expect(
      page.getByRole("button", { name: "Import STEP" }),
    ).toBeVisible();
  });
});
