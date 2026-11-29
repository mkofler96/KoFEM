// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";

// Aborting scripts keeps the app unmounted, so only index.html's inline styles apply (KOF-512).

test("the solver page body is light before the app mounts", async ({
  page,
}) => {
  await page.route("**/*", (route) =>
    route.request().resourceType() === "script"
      ? route.abort()
      : route.continue(),
  );
  await page.goto("/app/");
  await expect(page.locator("#root")).toBeEmpty();

  const body = await page.evaluate(() => {
    const style = getComputedStyle(document.body);
    return {
      background: style.backgroundColor,
      color: style.color,
      fontFamily: style.fontFamily,
    };
  });
  expect(body.background).toBe("rgb(244, 245, 247)");
  expect(body.color).toBe("rgb(13, 17, 23)");
  expect(body.fontFamily).toBe(
    '"IBM Plex Sans", "Helvetica Neue", Helvetica, Arial, sans-serif',
  );
});
