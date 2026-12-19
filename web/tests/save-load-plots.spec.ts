// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: Save analysis keeps the result plots with their own settings
// (KOF-631). The QA test of 13 Dec saved 3 plots, 4 probes and a ×10
// deformation scale and reopened 1 plot, no probes and an automatic scale.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp } from "./fixtures/app";

async function addPlot(page: Page, field: string): Promise<void> {
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId(`add-plot-${field}`).click();
}

async function addProbe(page: Page, x: number): Promise<void> {
  await page.getByTestId("probe-at-x").fill(String(x));
  await page.getByTestId("probe-at-y").fill("100");
  await page.getByTestId("probe-at-z").fill("50");
  await page.getByTestId("probe-at-add").click();
}

test("3 plots, 4 probes and a ×10 scale come back after Save and Load @pipeline", async ({
  page,
}) => {
  await page.goto("/app/?example=axial-bar");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  const factor = page.getByLabel("Deformation factor");

  // Plot 1 (displacement): two probes. Plot 2 (von Mises): ×10 and two
  // probes. Plot 3 (Ux): as it comes.
  await addProbe(page, 200);
  await addProbe(page, 400);
  await addPlot(page, "von-mises-stress");
  await factor.fill("10");
  await addProbe(page, 600);
  await addProbe(page, 800);
  await expect(page.getByTestId("probe-row-4")).toBeVisible();
  await addPlot(page, "ux");
  await page.getByTestId("tree-plot-2").click();

  const file = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "kofem-plots-")),
    "plots.vtu",
  );
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save analysis" }).click();
  await (await download).saveAs(file);

  await gotoApp(page);
  await page.getByTestId("load-analysis-input").setInputFiles(file);

  // It reopens on plot 2, at ×10 with its probes; plots 1 and 3 are there.
  await expect(page.getByTestId("panel-title")).toHaveText("Von Mises stress");
  await expect(factor).toHaveValue("10");
  await expect(page.getByTestId("probe-row-3")).toBeVisible();
  await expect(page.getByTestId("probe-row-4")).toBeVisible();
  await expect(page.locator("[data-testid^='tree-plot-']")).toHaveCount(3);
  await page.getByTestId("tree-plot-1").click();
  await expect(page.getByTestId("probe-row-1")).toBeVisible();
  await expect(page.getByTestId("probe-row-2")).toBeVisible();
  await expect(page.getByTestId("probe-row-3")).toHaveCount(0);
  await page.getByTestId("tree-plot-3").click();
  await expect(page.getByTestId("panel-title")).toHaveText("Ux");
});
