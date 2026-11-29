// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { withAnalytics } from "./fixtures/analytics";

// The consent banner (vite-analytics.ts) is injected verbatim into every page,
// so it takes its font and colours from the page it lands on: the public
// site's dark landing page, an example page in its light default and its dark
// theme, and the light app. WCAG AA asks 4.5:1 for text.

const THEMES = [
  { name: "landing, dark", path: "/", dark: false },
  { name: "example, light", path: "/examples/axial-bar/", dark: false },
  { name: "example, dark", path: "/examples/axial-bar/", dark: true },
  { name: "app, light", path: "/app/", dark: false },
];

interface BannerStyle {
  bodyFont: string;
  acceptFont: string;
  acceptText: string;
  acceptFill: string;
  linkText: string;
  bannerFill: string;
}

function readBannerStyle(page: Page): Promise<BannerStyle> {
  return page.evaluate(() => {
    const banner = document.getElementById("kofem-cookie-consent");
    const accept = banner?.querySelector('button[data-consent="granted"]');
    const link = banner?.querySelector("a");
    if (!banner || !accept || !link)
      throw new Error(
        "the consent banner, its Accept button or link is missing",
      );
    const acceptStyle = getComputedStyle(accept);
    return {
      bodyFont: getComputedStyle(document.body).fontFamily,
      acceptFont: acceptStyle.fontFamily,
      acceptText: acceptStyle.color,
      acceptFill: acceptStyle.backgroundColor,
      linkText: getComputedStyle(link).color,
      bannerFill: getComputedStyle(banner).backgroundColor,
    };
  });
}

function opaqueRgb(css: string): [number, number, number] {
  const match = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(css);
  if (!match) throw new Error(`not an rgb colour: ${css}`);
  if (match[4] !== undefined && Number(match[4]) !== 1)
    throw new Error(`colour is not opaque: ${css}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

// Relative luminance and contrast ratio as WCAG 2.x defines them.
function luminance(css: string): number {
  const [r, g, b] = opaqueRgb(css).map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

for (const theme of THEMES) {
  test(`cookie banner matches the page (${theme.name})`, async ({ page }) => {
    await withAnalytics(page);
    if (theme.dark)
      await page.addInitScript(() =>
        localStorage.setItem("kofem_docs_theme", "dark"),
      );
    await page.goto(theme.path);
    await expect(
      page.getByRole("dialog", { name: "Cookie consent" }),
    ).toBeVisible();

    const style = await readBannerStyle(page);
    expect.soft(style.acceptFont).toBe(style.bodyFont);
    expect.soft(style.acceptFont).toMatch(/^"IBM Plex Sans"/);
    expect
      .soft(contrast(style.acceptText, style.acceptFill))
      .toBeGreaterThanOrEqual(4.5);
    expect
      .soft(contrast(style.linkText, style.bannerFill))
      .toBeGreaterThanOrEqual(4.5);
  });
}
