// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-661: the first run that produces a result asks the user to accept the
// Terms of Use, once per browser and again when the terms change.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { TERMS_STORAGE_KEY } from "../src/lib/terms";

// A first visit: playwright.config.ts stores an acceptance for every other
// spec, so this one starts without it.
test.use({ storageState: { cookies: [], origins: [] } });

interface StoreWindow {
  __kofemStore: {
    getState(): { result: unknown; activeRun: unknown };
  };
}

const solved = (page: Page): Promise<boolean> =>
  page.evaluate(
    () =>
      (window as unknown as StoreWindow).__kofemStore.getState().result !==
      null,
  );

const running = (page: Page): Promise<boolean> =>
  page.evaluate(
    () =>
      (window as unknown as StoreWindow).__kofemStore.getState().activeRun !==
      null,
  );

const termsDialog = (page: Page) =>
  page.getByRole("dialog", { name: "Terms of Use" });

test("the first solve asks to accept the Terms of Use and runs once agreed", async ({
  page,
}) => {
  await gotoExample(page, "cantilever-beam");
  await page.getByRole("button", { name: /Run static solve/ }).click();

  const dialog = termsDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("not certified");
  await expect(
    dialog.getByRole("link", { name: "Read the Terms of Use" }),
  ).toHaveAttribute("href", "/terms/");
  expect(await running(page)).toBe(false);
  expect(await solved(page)).toBe(false);

  await dialog.getByRole("button", { name: "I agree" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("colorbar")).toBeVisible();

  // The acceptance is kept in this browser: after a reload, solving asks
  // nothing.
  await gotoExample(page, "cantilever-beam");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  await expect(termsDialog(page)).toHaveCount(0);
});

test("closing the Terms of Use without agreeing leaves the model unsolved", async ({
  page,
}) => {
  await gotoExample(page, "cantilever-beam");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await run.click();
  await termsDialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(termsDialog(page)).toHaveCount(0);
  expect(await running(page)).toBe(false);
  expect(await solved(page)).toBe(false);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), TERMS_STORAGE_KEY),
  ).toBeNull();

  // Escape closes it the same way, and the next click asks again.
  await expect(run).toBeEnabled();
  await run.click();
  await expect(termsDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(termsDialog(page)).toHaveCount(0);
  expect(await solved(page)).toBe(false);
});

test("an acceptance of an older version of the terms asks again", async ({
  page,
}) => {
  await page.addInitScript((key) => {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: "2000-01-01",
        acceptedAt: "2000-01-01T00:00:00.000Z",
      }),
    );
  }, TERMS_STORAGE_KEY);
  await gotoExample(page, "cantilever-beam");
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await expect(termsDialog(page)).toBeVisible();
  expect(await running(page)).toBe(false);
});

test("a topology optimization asks before it runs too", async ({ page }) => {
  await gotoExample(page, "mbb-beam-topopt");
  await openTree(page, "topopt");
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(termsDialog(page)).toBeVisible();
  expect(await running(page)).toBe(false);
});
