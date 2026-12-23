// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";

export const GA_ID = "G-TEST000000";

// Fill in the measurement ID the test build lacks, stub Google and record what
// would have gone to it.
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
