// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each result plot keeps its own settings (KOF-631): legend range, nodal
// averaging, deformation scale and probes set on one plot are there again
// when the user comes back to it, and none of them shows on another plot. A
// plot can be renamed, so two plots of one field can be told apart.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";

async function solveAxialBar(page: Page): Promise<void> {
  await page.goto("/app/?example=axial-bar");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

async function addPlot(page: Page, field: string): Promise<void> {
  await page.getByTestId("tree-add-results").click();
  await page.getByTestId(`add-plot-${field}`).click();
}

test("a plot keeps its legend, averaging, scale and probes @pipeline", async ({
  page,
}) => {
  await solveAxialBar(page);
  const title = page.getByTestId("panel-title");
  await expect(title).toHaveText("Displacement (magnitude)");
  const factor = page.getByLabel("Deformation factor");
  const autoFactor = await factor.inputValue();

  // Plot 2, von Mises: pin the legend, average by patch, draw at 50 and
  // read a probe.
  await addPlot(page, "von-mises-stress");
  await expect(title).toHaveText("Von Mises stress");
  await page.getByTestId("legend-edit").click();
  await page.getByTestId("legend-min").fill("0");
  await page.getByTestId("legend-max").fill("40");
  await page.getByTestId("legend-max").press("Enter");
  await page.getByTestId("legend-close").click();
  await expect(page.getByTestId("colorbar-manual")).toBeVisible();
  await page.getByTestId("nodal-averaging").selectOption("patch");
  await factor.fill("50");
  await page.getByTestId("probe-at-x").fill("500");
  await page.getByTestId("probe-at-y").fill("50");
  await page.getByTestId("probe-at-z").fill("100");
  await page.getByTestId("probe-at-add").click();
  await expect(page.getByTestId("probe-row-1")).toBeVisible();
  // The pinned legend needed a fresh pin after the averaging changed.
  await page.getByTestId("legend-edit").click();
  await page.getByTestId("legend-min").fill("0");
  await page.getByTestId("legend-max").fill("40");
  await page.getByTestId("legend-max").press("Enter");
  await page.getByTestId("legend-close").click();

  // Plot 1 shows none of it.
  await page.getByTestId("tree-plot-1").click();
  await expect(title).toHaveText("Displacement (magnitude)");
  await expect(page.getByTestId("colorbar-manual")).toHaveCount(0);
  await expect(factor).toHaveValue(autoFactor);
  await expect(page.getByTestId("probe-row-1")).toHaveCount(0);

  // Back on plot 2, all of it is there again.
  await page.getByTestId("tree-plot-2").click();
  await expect(title).toHaveText("Von Mises stress");
  await expect(page.getByTestId("colorbar-manual")).toBeVisible();
  await expect(page.getByTestId("nodal-averaging")).toHaveValue("patch");
  await expect(factor).toHaveValue("50");
  await expect(page.getByTestId("probe-row-1")).toBeVisible();
});

test("a plot can be renamed, and an empty name gives back its field's @pipeline", async ({
  page,
}) => {
  await solveAxialBar(page);
  await addPlot(page, "uy");
  await addPlot(page, "uy");
  await expect(page.getByTestId("tree-plot-2")).toHaveText("uy");
  await expect(page.getByTestId("tree-plot-3")).toHaveText("uy");

  await page.getByTestId("plot-name").fill("Uy, second look");
  await expect(page.getByTestId("tree-plot-3")).toHaveText("Uy, second look");
  await expect(page.getByTestId("panel-title")).toHaveText("Uy, second look");
  await expect(page.getByTestId("tree-plot-2")).toHaveText("uy");

  await page.getByTestId("plot-name").fill("");
  await expect(page.getByTestId("tree-plot-3")).toHaveText("uy");
});

test("averaging set on one model does not carry over to the next @pipeline", async ({
  page,
}) => {
  await solveAxialBar(page);
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  await page.getByTestId("nodal-averaging").selectOption("none");

  // The next model, opened in the same session.
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "New analysis" }).click();
  await page.getByTestId("start-tile-surface-pressure").click();
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  await expect(page.getByTestId("nodal-averaging")).toHaveValue("element");
});
