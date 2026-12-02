// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

// Icon glyphs (▶, ●, ✓) have no letter or digit and keep their own size.

const MIN_TEXT_PX = 11;

interface SmallText {
  view: string;
  text: string;
  fontSize: number;
  className: string;
}

function textBelowMinimum(page: Page, view: string): Promise<SmallText[]> {
  return page.evaluate(
    ({ min, view }) => {
      const found: SmallText[] = [];
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent?.trim() ?? "";
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        const el = node.parentElement;
        if (!el || !el.checkVisibility({ visibilityProperty: true })) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        const fontSize = parseFloat(getComputedStyle(el).fontSize);
        if (fontSize < min)
          found.push({
            view,
            text: text.slice(0, 40),
            fontSize,
            className: el.className.toString(),
          });
      }
      return found;
    },
    { min: MIN_TEXT_PX, view },
  );
}

// A phone opens with the panel closed; a tree selection keeps it open.
async function walkPanels(
  page: Page,
  device: "desktop" | "phone",
): Promise<SmallText[]> {
  const found: SmallText[] = [];
  const check = async (view: string) => {
    await expect(page.getByTestId("panel-title")).toBeVisible();
    found.push(...(await textBelowMinimum(page, view)));
  };
  await bootstrapCantilever(page);
  if (device === "phone")
    await page.getByRole("button", { name: "Show panel" }).click();
  await check("geometry");

  await page.getByTestId("tree-add-geometry").click();
  await expect(page.getByRole("button", { name: "Import STEP" })).toBeVisible();
  await check("import cards");

  await page.getByTestId("tree-body-1").click();
  await check("body");

  await openTree(page, "mesh");
  await check("mesh");

  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  await check("results");

  await openTree(page, "static");
  await expect(page.getByRole("button", { name: /^▶\s*LOGS/u })).toBeVisible();
  await check("solve log");

  await openTree(page, "topopt");
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByLabel("Max iters")).toBeVisible();
  await check("optimization");
  return found;
}

test("no text in the solver is smaller than 11px on a desktop screen", async ({
  page,
}) => {
  expect(await walkPanels(page, "desktop")).toEqual([]);
});

test("the top-bar wordmark has no letter-spacing", async ({ page }) => {
  await bootstrapCantilever(page);
  const wordmark = page.getByRole("banner").getByText("KoFEM", { exact: true });
  await expect(wordmark).toHaveCSS("letter-spacing", "normal");
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("no text in the solver is smaller than 11px", async ({ page }) => {
    expect(await walkPanels(page, "phone")).toEqual([]);
  });
});
