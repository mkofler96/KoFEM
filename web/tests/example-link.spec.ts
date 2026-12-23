// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Opening an example by link (KOF-622): a link to an example that does not
// exist says so on the start screen, and a load in progress says what it
// is doing instead of showing only greyed-out tiles.

import { test, expect } from "./coverage";

test.describe("German browser", () => {
  test.use({ locale: "de-DE" });

  test("a link to an unknown example says so on the start screen", async ({
    page,
  }) => {
    const dialogs: string[] = [];
    page.on("dialog", async (d) => {
      dialogs.push(d.message());
      await d.dismiss();
    });
    await page.goto("/app/?example=does-not-exist");
    const error = page.getByTestId("example-error");
    await expect(error).toBeVisible();
    await expect(error).toHaveText(/Kein Beispiel „does-not-exist“/);
    await expect(page.getByTestId("start-screen")).toBeVisible();
    expect(dialogs).toEqual([]);
  });

  test("an invalid example id says so on the start screen", async ({
    page,
  }) => {
    await page.goto("/app/?example=..%2Fsecret");
    await expect(page.getByTestId("example-error")).toHaveText(
      /Ungültige Beispiel-ID/,
    );
  });

  test("an example that is loading says so", async ({ page }) => {
    // The example's file is held until the test has seen the loading state.
    let release: () => void = () => {
      throw new Error("the example file was never requested");
    };
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/examples/axial-bar.vtu", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/app/?example=axial-bar");
    const loading = page.getByTestId("example-loading");
    await expect(loading).toBeVisible();
    await expect(loading).toHaveText(/Zugstab wird geöffnet/);
    release();
    await expect(loading).toBeHidden();
    await expect(page.getByTestId("start-screen")).toBeHidden();
  });
});
