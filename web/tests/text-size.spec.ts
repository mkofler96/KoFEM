// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

// 11px is the smallest text the solver sets (KOF-514): every label a user
// reads, section labels and hints included, renders at 11px or larger, on a
// desktop screen and on a phone. Icon glyphs (▶, ●, ✓) carry no letter or
// digit and are not text a user reads, so they keep their own size.

const MIN_TEXT_PX = 11;

interface SmallText {
  view: string;
  text: string;
  fontSize: number;
  className: string;
}

// Every visible text node with a letter or digit whose computed font size is
// below the minimum.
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

// Walk the solver's panels on the cantilever: the import cards, a body, the
// mesh controls, a static study solved to its log and results, and an
// optimization study with its advanced settings open. Returns the text below
// the minimum in every view, so one run names all of it.
async function walkPanels(page: Page): Promise<SmallText[]> {
  const found: SmallText[] = [];
  const check = async (view: string) => {
    found.push(...(await textBelowMinimum(page, view)));
  };
  await bootstrapCantilever(page);
  const showPanel = page.getByRole("button", { name: "Show panel" });
  const reveal = async () => {
    if (await showPanel.isVisible()) await showPanel.click();
  };
  await reveal();
  await expect(page.getByTestId("panel-title")).toBeVisible();
  await check("geometry");

  await page.getByTestId("tree-add-geometry").click();
  await reveal();
  await expect(page.getByRole("button", { name: "Import STEP" })).toBeVisible();
  await check("import cards");

  await page.getByTestId("tree-body-1").click();
  await reveal();
  await check("body");

  await openTree(page, "mesh");
  await reveal();
  await check("mesh");

  await openTree(page, "static");
  await reveal();
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  await reveal();
  await check("results");

  await openTree(page, "static");
  await reveal();
  await expect(page.getByRole("button", { name: /logs/i })).toBeVisible();
  await check("solve log");

  await openTree(page, "topopt");
  await reveal();
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByLabel("Max iters")).toBeVisible();
  await check("optimization");
  return found;
}

test("no text in the solver is smaller than 11px on a desktop screen", async ({
  page,
}) => {
  expect(await walkPanels(page)).toEqual([]);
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
    expect(await walkPanels(page)).toEqual([]);
  });
});
