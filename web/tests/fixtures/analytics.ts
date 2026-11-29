// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";

// The test build carries no measurement ID, so each page's HTML gets one the
// way the Docker entrypoint fills it in, and Google's endpoints are stubbed.
export const GA_ID = "G-TEST000000";

// Enable the loader on every page and record what would have gone to Google.
export async function withAnalytics(page: Page): Promise<string[]> {
  const googleRequests: string[] = [];
  await page.route(
    (url) =>
      url.hostname === "localhost" &&
      (url.pathname.endsWith("/") || url.pathname.endsWith(".html")),
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replaceAll("__KOFEM_GA_ID__", GA_ID);
      await route.fulfill({ response, body: html });
    },
  );
  await page.route(
    /googletagmanager\.com|google-analytics\.com/,
    async (route) => {
      googleRequests.push(route.request().url());
      await route.fulfill({
        contentType: "application/javascript",
        body: "/* gtag.js stub */",
      });
    },
  );
  return googleRequests;
}
