// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → Report (KOF-391): click Report on a plot and open the saved file
// in a page of its own that may load nothing from anywhere; every request it
// makes is recorded.

import { readFile } from "node:fs/promises";
import { expect } from "../coverage";
import type { Browser, Page } from "@playwright/test";

export async function saveReport(
  page: Page,
  browser: Browser,
  plot = "tree-plot-1",
): Promise<{ report: Page; html: string; requests: string[] }> {
  await page.getByTestId(plot).click();
  const button = page.getByTestId("report-save");
  await expect(button).toBeEnabled();
  const download = page.waitForEvent("download");
  await button.click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.html$/);
  const path = await file.path();
  const html = await readFile(path, "utf8");
  const context = await browser.newContext();
  const report = await context.newPage();
  const requests: string[] = [];
  report.on("request", (request) => requests.push(request.url()));
  await report.setContent(html, { waitUntil: "load" });
  return { report, html, requests };
}
