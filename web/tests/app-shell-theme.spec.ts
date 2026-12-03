// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp } from "./fixtures/app";

// The solver's design tokens live in one stylesheet that index.html links
// before the app bundle (KOF-531). Aborting scripts keeps the app unmounted,
// so only index.html and the stylesheets it links apply (KOF-512).

/** The token's value on :root, resolved to the form computed styles use. */
function resolvedToken(
  page: Page,
  name: string,
  property: "color" | "fontFamily" = "color",
): Promise<string> {
  return page.evaluate(
    ([token, prop]) => {
      const value = getComputedStyle(document.documentElement)
        .getPropertyValue(token)
        .trim();
      if (value === "") throw new Error(`${token} is not defined on :root`);
      const probe = document.createElement("span");
      probe.style[prop] = value;
      document.documentElement.append(probe);
      const resolved = getComputedStyle(probe)[prop];
      probe.remove();
      return resolved;
    },
    [name, property] as const,
  );
}

test("the solver page body takes the tokens before the app mounts", async ({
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
  expect(body.background).toBe(await resolvedToken(page, "--bg"));
  expect(body.color).toBe(await resolvedToken(page, "--ink"));
  expect(body.fontFamily).toBe(
    await resolvedToken(page, "--font-sans", "fontFamily"),
  );
});

test("the mounted shell takes the same tokens as the body", async ({
  page,
}) => {
  await gotoApp(page);
  const shell = await page.evaluate(() => {
    const root = document.getElementById("root")?.firstElementChild;
    if (!root) throw new Error("the app has not mounted a shell in #root");
    const style = getComputedStyle(root);
    return {
      background: style.backgroundColor,
      color: style.color,
      fontFamily: style.fontFamily,
    };
  });
  expect(shell.background).toBe(await resolvedToken(page, "--bg"));
  expect(shell.color).toBe(await resolvedToken(page, "--ink"));
  expect(shell.fontFamily).toBe(
    await resolvedToken(page, "--font-sans", "fontFamily"),
  );
  // The cookie banner (vite-analytics.ts) reads the public site's name.
  expect(await resolvedToken(page, "--text")).toBe(
    await resolvedToken(page, "--ink"),
  );
});
