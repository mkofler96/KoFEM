// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Downloads are named after the model (KOF-543): an imported part is named
// after its file, and meshing it keeps that name, so the saved analysis and
// the top bar carry the part's name rather than the mesh kind.

import { expect, test } from "@playwright/test";
import { fixturePath, importStep } from "./fixtures/app";

test("a meshed part keeps its file's name, and saves under it @pipeline", async ({
  page,
}) => {
  await importStep(page, fixturePath("tube.stp"));
  const crumb = page.getByRole("banner").getByText("tube", { exact: true });
  await expect(crumb).toBeVisible();

  await page.getByRole("button").filter({ hasText: "Generate mesh" }).click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();
  await expect(crumb).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Save analysis" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("tube.vtu");
});
