// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Locator, Page } from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";
import { fixturePath, gotoApp } from "./fixtures/app";

// KOF-538: the ways to start your own model sit in a "Start Your Own" panel
// left of the start screen; the tutorial and the examples stay in the
// viewport. On a phone the drawer starts closed and carries the panel.

function startPanel(page: Page): Locator {
  return page.getByRole("complementary", { name: "Start Your Own" });
}

function startScreen(page: Page): Locator {
  return page.getByTestId("start-screen");
}

const ENTRIES = [
  "New Empty Analysis",
  /From STEP/,
  /From IGES/,
  /Open KoFEM File/,
  /From STL/,
];

async function chooserAccept(page: Page, entry: RegExp): Promise<string> {
  const chooser = page.waitForEvent("filechooser");
  await startPanel(page).getByRole("button", { name: entry }).click();
  const accept = await (await chooser).element().getAttribute("accept");
  if (accept === null) throw new Error(`${entry} opened no accept filter`);
  return accept;
}

test.describe("at desktop width", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the Start Your Own panel sits left of the start screen with all five entries", async ({
    page,
  }) => {
    await gotoApp(page);
    await expect(startPanel(page).getByRole("button")).toHaveText(ENTRIES);
    const stl = startPanel(page).getByRole("button", { name: /From STL/ });
    await expect(stl).toBeDisabled();
    await expect(stl).toContainText("Coming soon");

    const panel = await startPanel(page).boundingBox();
    const screen = await startScreen(page).boundingBox();
    if (panel === null || screen === null) throw new Error("not laid out");
    expect(panel.x).toBe(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(screen.x);

    // The start screen keeps the tutorial and the examples, not the starts.
    await expect(startScreen(page).getByRole("heading")).toHaveText([
      "Tutorials",
      "Showcases",
      "Validation",
      "NAFEMS",
    ]);
    await expect(
      startScreen(page).getByRole("button", { name: "Tutorial", exact: true }),
    ).toBeVisible();
    await expect(startPanel(page)).not.toContainText("Tutorial");
  });

  test("the example rows show four tiles beside the panel", async ({
    page,
  }) => {
    await gotoApp(page);
    const items = startScreen(page)
      .getByRole("region", { name: "Validation" })
      .getByRole("listitem");
    await expect(items.first()).toBeVisible();
    const tops = await items.evaluateAll((lis) =>
      lis
        .map((li) => li.getBoundingClientRect())
        .filter((r) => r.height > 0)
        .map((r) => Math.round(r.top)),
    );
    expect(tops.filter((t) => t === tops[0])).toHaveLength(4);
  });

  test("New Empty Analysis opens the empty analysis", async ({ page }) => {
    await gotoApp(page);
    await startPanel(page)
      .getByRole("button", { name: "New Empty Analysis" })
      .click();
    await expect(page.getByTestId("panel-title")).toHaveText("Add geometry");
    await expect(
      page.getByRole("navigation", { name: "Model tree" }),
    ).toBeVisible();
    await expect(startPanel(page)).toHaveCount(0);
    await expect(startScreen(page)).toBeHidden();
  });

  test("From STEP and From IGES open the CAD import", async ({ page }) => {
    await gotoApp(page);
    expect(await chooserAccept(page, /From STEP/)).toBe(".stp,.step");
    expect(await chooserAccept(page, /From IGES/)).toBe(".igs,.iges");
  });

  test("From STEP imports the picked file @pipeline", async ({ page }) => {
    await gotoApp(page);
    const chooser = page.waitForEvent("filechooser");
    await startPanel(page)
      .getByRole("button", { name: /From STEP/ })
      .click();
    await (await chooser).setFiles(fixturePath("tube.stp"));
    await expect(
      page.getByRole("button").filter({ hasText: "Generate mesh" }),
    ).toBeVisible();
    await expect(startPanel(page)).toHaveCount(0);
  });

  test("the panel waits while the tutorial downloads", async ({ page }) => {
    let release: () => void = () => {
      throw new Error("the tutorial download was never requested");
    };
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/samples/wall-bracket.step", async (route) => {
      await held;
      await route.continue();
    });
    await gotoApp(page);
    const requested = page.waitForRequest("**/samples/wall-bracket.step");
    await startScreen(page)
      .getByRole("button", { name: "Tutorial", exact: true })
      .click();
    await requested;
    for (const entry of ENTRIES)
      await expect(
        startPanel(page).getByRole("button", { name: entry }),
      ).toBeDisabled();
    release();
    await expect(page.getByTestId("sample-guide")).toBeVisible();
    // The tutorial is open, so nothing is on its way any more: a later
    // return to the start page finds the starts enabled.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __kofemStore: {
                  getState(): { startOpening: string | null };
                };
              }
            ).__kofemStore.getState().startOpening,
        ),
      )
      .toBeNull();
  });

  test("a failed import from the panel says why in the panel @pipeline", async ({
    page,
  }) => {
    const file = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "kofem-broken-")),
      "broken.step",
    );
    fs.writeFileSync(file, "not a STEP file");
    await gotoApp(page);
    await startPanel(page)
      .locator('input[type="file"][accept=".stp,.step"]')
      .setInputFiles(file);
    await expect(startPanel(page).getByRole("alert")).not.toBeEmpty();
    await expect(startScreen(page).getByRole("alert")).toHaveCount(0);
  });

  test("Open KoFEM File picks a saved analysis", async ({ page }) => {
    await gotoApp(page);
    expect(await chooserAccept(page, /Open KoFEM File/)).toBe(".vtu,.zip");
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the drawer starts closed and carries the panel", async ({ page }) => {
    await gotoApp(page);
    await expect(
      startScreen(page).getByRole("button", { name: "Tutorial", exact: true }),
    ).toBeVisible();
    await expect(startPanel(page)).toHaveCount(0);

    await page.getByRole("button", { name: "Show panel" }).tap();
    await expect(startPanel(page).getByRole("button")).toHaveText(ENTRIES);
    await startPanel(page)
      .getByRole("button", { name: "New Empty Analysis" })
      .tap();
    await expect(
      page.getByRole("button", { name: "Import STEP" }),
    ).toBeVisible();
  });
});
