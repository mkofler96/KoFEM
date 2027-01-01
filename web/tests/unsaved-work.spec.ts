// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Leaving the page drops the model, its mesh and its results (KOF-619). With
// unsaved work the browser asks first; without, nothing does.

import type { Dialog, Page } from "@playwright/test";
import { test, expect } from "./coverage";
import {
  APP_PATH,
  changeExample,
  fixturePath,
  gotoApp,
  gotoExample,
  importStep,
} from "./fixtures/app";
import {
  startReleaseServer,
  type ReleaseServer,
} from "./fixtures/releaseServer";

const EXAMPLE = "axial-bar";

// The questions the page raises from here on, each answered `answer`. Reading
// them waits for the answers on their way: the page can load again before
// Playwright has the browser's receipt, and a test that ended there failed on
// it (KOF-672).
function watchDialogs(
  page: Page,
  answer: "stay" | "go",
): () => Promise<string[]> {
  const asked: string[] = [];
  const answers: Promise<void>[] = [];
  page.on("dialog", (dialog: Dialog) => {
    asked.push(dialog.type());
    answers.push(answer === "go" ? dialog.accept() : dialog.dismiss());
  });
  return async () => {
    await Promise.all(answers);
    return asked;
  };
}

// Reload from inside the page, as the browser's button would: page.reload()
// waits for a load that a declined question never brings.
const reload = (page: Page) =>
  page.evaluate(() => {
    window.location.reload();
  });

async function saveAnalysis(page: Page): Promise<void> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save analysis" }).click();
  await download;
}

test("a changed example asks before a reload, and staying keeps the change", async ({
  page,
}) => {
  await gotoExample(page, EXAMPLE);
  await changeExample(page);

  const asked = watchDialogs(page, "stay");
  await reload(page);
  await expect.poll(asked).toEqual(["beforeunload"]);
  await expect(page.getByTestId("large-deformation")).toBeChecked();
});

test("an imported CAD file asks before the tab closes @pipeline", async ({
  page,
}) => {
  await importStep(page, fixturePath("I_beam.step"));

  const asked = watchDialogs(page, "stay");
  await page.close({ runBeforeUnload: true });
  await expect.poll(asked).toEqual(["beforeunload"]);
  expect(page.isClosed()).toBe(false);
});

test("the empty start screen reloads without a question", async ({ page }) => {
  await gotoApp(page);
  // The browser asks only on a page the user has clicked.
  await page.getByRole("button", { name: "Site menu" }).click();

  const asked = watchDialogs(page, "go");
  await page.reload();
  await expect(page.getByTestId("start-screen")).toBeVisible();
  expect(await asked()).toEqual([]);
});

test("an example looked through but not changed reloads without a question", async ({
  page,
}) => {
  await gotoExample(page, EXAMPLE);
  // Every entry of the tree, and every eye, which hides it in the viewport.
  const entries = page
    .locator("nav")
    .locator("[data-testid^=tree-]:not([data-testid^=tree-add])")
    .and(page.locator(":not([data-testid^=tree-group])"))
    .and(page.locator(":not([data-testid^=tree-delete])"));
  for (const entry of await entries.all()) await entry.click();

  const asked = watchDialogs(page, "go");
  await page.reload();
  await expect(page.getByRole("banner")).toBeVisible();
  expect(await asked()).toEqual([]);
});

test("a saved analysis reloads without a question until it changes again", async ({
  page,
}) => {
  await gotoExample(page, EXAMPLE);
  await changeExample(page);
  await saveAnalysis(page);

  const asked = watchDialogs(page, "stay");
  await page.getByTestId("load-increments").fill("7");
  await page.getByTestId("load-increments").blur();
  await reload(page);
  await expect.poll(asked).toEqual(["beforeunload"]);

  await saveAnalysis(page);
  await page.reload();
  await expect(page.getByRole("banner")).toBeVisible();
  expect(await asked()).toEqual(["beforeunload"]);
});

test("a site link asks once about unsaved work, and not without", async ({
  page,
}) => {
  const asked = watchDialogs(page, "go");
  const home = page
    .getByRole("banner")
    .getByRole("link", { name: "KoFEM home" });

  await gotoExample(page, EXAMPLE);
  await home.click();
  await expect(page).toHaveURL("/");
  expect(await asked()).toEqual([]);

  await gotoExample(page, EXAMPLE);
  await changeExample(page);
  await home.click();
  await expect(page).toHaveURL("/");
  expect(await asked()).toEqual(["confirm"]);
});

test.describe("the update message's Reload", () => {
  test.use({ serviceWorkers: "allow" });

  const updateTest = test.extend<{ server: ReleaseServer }>({
    server: async ({}, use) => {
      const server = await startReleaseServer();
      await use(server);
      await server.close();
    },
  });

  // Open the example on a release that a newer one is ready to replace.
  async function openOutdated(page: Page, server: ReleaseServer) {
    await page.goto(`${server.origin}${APP_PATH}`);
    await expect
      .poll(() =>
        page.evaluate(() => navigator.serviceWorker.controller !== null),
      )
      .toBe(true);
    await page.goto(`${server.origin}${APP_PATH}?example=${EXAMPLE}`);
    await expect(page.getByTestId("large-deformation")).toBeVisible();
    server.deploy("0123456789abcdef");
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("no service worker is registered");
      await registration.update();
    });
    return page
      .getByTestId("update-prompt")
      .getByRole("button", { name: "Reload" });
  }

  updateTest(
    "an unchanged example reloads without a question",
    async ({ page, server }) => {
      const button = await openOutdated(page, server);
      const asked = watchDialogs(page, "go");
      const reloaded = page.waitForEvent("load");
      await button.click();
      await reloaded;
      expect(await asked()).toEqual([]);
    },
  );

  updateTest("unsaved work is asked about once", async ({ page, server }) => {
    const button = await openOutdated(page, server);
    await changeExample(page);
    const asked = watchDialogs(page, "go");
    const reloaded = page.waitForEvent("load");
    await button.click();
    await reloaded;
    expect(await asked()).toEqual(["confirm"]);
  });
});
