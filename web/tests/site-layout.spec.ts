// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";

const PAGES = [
  "/",
  "/examples/",
  "/examples/plate-with-hole/",
  "/examples/mbb-beam-topopt/",
  "/theory/",
  "/theory/foundations/what-is-fem/",
  "/theory/foundations/consistent-units/",
  "/notes/",
  "/notes/v0.7.0/",
  "/notes/v0.7.0/rust-solver/",
];

test.use({ javaScriptEnabled: false });

test("public pages share navigation and typography without JavaScript", async ({
  page,
}) => {
  const appearances = [];
  for (const path of PAGES) {
    await page.goto(path);
    const header = page.getByRole("banner");
    await expect(header).toHaveCount(1);
    const home = header.getByRole("link", { name: "KoFEM home" });
    await expect(home).toHaveAttribute("href", "/");
    await expect(
      header.getByRole("link", { name: "Examples", exact: true }),
    ).toHaveAttribute("href", "/examples/");
    await expect(
      header.getByRole("link", { name: "Theory", exact: true }),
    ).toHaveAttribute("href", "/theory/");
    await expect(
      header.getByRole("link", { name: "Notes", exact: true }),
    ).toHaveAttribute("href", "/notes/");
    await expect(
      header.locator(".site-links > a:not([class]), .site-more > summary"),
    ).toHaveText(["Examples", "Theory", "Notes", "More"]);
    const solver = header.getByRole("link", { name: /Start Solver/ });
    await expect(solver).toHaveAttribute("href", "/app/");
    await header.getByText("More", { exact: true }).click();
    await expect(
      header.getByRole("link", { name: "Cookie settings" }),
    ).toBeVisible();
    appearances.push(
      await home.evaluate((element) => {
        // Font and size, not colour: the example pages are light, the
        // landing page dark.
        const style = getComputedStyle(element);
        return [style.fontFamily, style.fontSize];
      }),
    );
  }
  for (const appearance of appearances)
    expect(appearance).toEqual(appearances[0]);
});

// An arrow on a link says it opens a new tab. Only GitHub does.
test("no header link that opens in the same tab carries an arrow", async ({
  page,
}) => {
  for (const path of PAGES) {
    await page.goto(path);
    const sameTab = page.getByRole("banner").locator("a:not([target])");
    await expect(sameTab.first()).toBeVisible();
    await expect(sameTab.locator("svg")).toHaveCount(0);
  }
});

for (const width of [320, 390]) {
  test(`public navigation fits a ${width}px screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const path of PAGES) {
      await page.goto(path);
      const header = page.getByRole("banner");
      await expect(
        header.getByRole("link", { name: /Start Solver/ }),
      ).toBeInViewport();
      expect(
        await header.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return element.scrollWidth <= bounds.width;
        }),
      ).toBe(true);
    }
  });
}
