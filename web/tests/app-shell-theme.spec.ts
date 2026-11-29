// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";

// What /app/ shows before the app mounts (KOF-512): only the inline styles of
// web/app/index.html apply, so the body must already carry the app's light
// background and ink, or a slow load flashes another theme. Blocking every
// script keeps the app from mounting, leaving index.html's styles alone.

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
  expect(body.fontFamily).toContain("IBM Plex Sans");
  expect(body.fontFamily).not.toContain("Inter");
});
