// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Wireframe on a result plot (KOF-631): the coloured result surface is drawn
// as its triangles' edges, so the plot can be seen through; Surface fills it
// again. Before, the filled result surface hid every edge the Wireframe
// representation added, so the button changed nothing visible.

import { test, expect } from "./coverage";
import { drawnWireframes } from "./fixtures/viewport";

test("Wireframe draws the result plot as coloured edges @pipeline", async ({
  page,
}) => {
  await page.goto("/app/?example=axial-bar");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  expect(await drawnWireframes(page, "result-surface")).toEqual([false]);

  await page.getByRole("button", { name: "Wireframe", exact: true }).click();
  expect(await drawnWireframes(page, "result-surface")).toEqual([true]);

  await page.getByRole("button", { name: "Surface", exact: true }).click();
  expect(await drawnWireframes(page, "result-surface")).toEqual([false]);
});
