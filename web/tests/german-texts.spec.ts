// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Text the German app showed in English (KOF-622): the cookie banner, the
// examples' names, the bodies a material is used by and a group's faces.

import { test, expect } from "./coverage";
import { withAnalytics } from "./fixtures/analytics";
import { gotoApp, gotoExample } from "./fixtures/app";

test.describe("German browser", () => {
  test.use({ locale: "de-DE" });

  test("the cookie banner asks in German", async ({ page }) => {
    await withAnalytics(page);
    await gotoApp(page);
    const banner = page.getByRole("dialog", { name: "Cookie-Einwilligung" });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Wir verwenden Cookies von Google");
    await expect(banner.getByRole("link")).toHaveText(
      "Datenschutz und Cookies",
    );
    await expect(
      banner.getByRole("button", { name: "Ablehnen" }),
    ).toBeVisible();
    await expect(
      banner.getByRole("button", { name: "Zustimmen" }),
    ).toBeVisible();
  });

  test("the start screen names the examples in German", async ({ page }) => {
    await gotoApp(page);
    // Each section shows its first row of tiles.
    await expect(page.getByTestId("start-tile-axial-bar")).toHaveText(
      "Zugstab",
    );
    await expect(page.getByTestId("start-tile-mbb-beam-topopt")).toHaveText(
      "MBB-Balken, Topologieoptimierung",
    );
  });

  test("a material lists its bodies and a support its faces in German", async ({
    page,
  }) => {
    await gotoExample(page, "tie-cantilever");
    await page.getByTestId("tree-material-1").click();
    await expect(page.getByText("Körper 1", { exact: true })).toHaveCount(2);
    await expect(page.getByText("Body 1", { exact: true })).toHaveCount(0);
    await page.getByTestId("tree-bc-1").click();
    // The clamp is on CAD face 4, named as the status bar names it (KOF-632).
    await expect(page.getByText("Fläche 4", { exact: true })).toBeVisible();
    await expect(page.getByText("Face 4", { exact: true })).toHaveCount(0);
  });
});
