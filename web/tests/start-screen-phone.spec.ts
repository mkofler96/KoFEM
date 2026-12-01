// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp } from "./fixtures/app";

// An example section on the start screen shows only its first row of tiles
// (KOF-542). On a phone the hidden rows must take no height: when they kept a
// row gap, each one showed as a thin strip under the first row and caught
// taps meant for the tiles.

const EXAMPLE_SECTIONS = ["Showcases", "Validation", "NAFEMS"];

function section(page: Page, name: string) {
  return page.getByTestId("start-screen").getByRole("region", { name });
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("each example section is exactly its first tile row tall", async ({
    page,
  }) => {
    await gotoApp(page);
    for (const name of EXAMPLE_SECTIONS) {
      const list = section(page, name).getByRole("list");
      await expect(list.getByRole("listitem").first()).toBeVisible();
      const heights = await list.evaluate((ul) => ({
        list: ul.getBoundingClientRect().height,
        firstRow: (ul.firstElementChild as HTMLElement).getBoundingClientRect()
          .height,
        // Tiles past the first row that start inside the list's clip, where
        // they show and catch taps.
        hiddenAbove: [...ul.children].filter(
          (li) =>
            li.getBoundingClientRect().top >
              (ul.firstElementChild as HTMLElement).getBoundingClientRect()
                .top &&
            li.getBoundingClientRect().top < ul.getBoundingClientRect().bottom,
        ).length,
      }));
      expect(heights.list, name).toBeCloseTo(heights.firstRow, 0);
      expect(heights.hiddenAbove, name).toBe(0);
    }
  });

  test("a tapped example tile opens that example", async ({ page }) => {
    await gotoApp(page);
    await section(page, "Validation")
      .getByRole("button", { name: "Bar under End Pressure" })
      .tap();
    await expect(page.getByTestId("start-screen")).toBeHidden();
    await page.getByRole("button", { name: "Site menu" }).click();
    await expect(
      page.getByRole("menuitem", { name: /^Back to/ }),
    ).toHaveAttribute("href", "/examples/surface-pressure/");
  });
});
