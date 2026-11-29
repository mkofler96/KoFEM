// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from "fs";
import path from "path";
import { expect, type Page } from "@playwright/test";

// The solver app is served at /app/ (the marketing landing lives at "/").
export const APP_PATH = "/app/";

// Absolute path of a committed CAD fixture in `test_files/`. Throws when the
// file is missing so a deleted or renamed fixture fails the test instead of
// skipping it.
export function fixturePath(name: string): string {
  const file = path.resolve("..", "test_files", name);
  if (!fs.existsSync(file)) {
    throw new Error(`Test fixture not found: ${file}`);
  }
  return file;
}

// Open the solver app with an empty model.
export async function gotoApp(page: Page): Promise<void> {
  await page.goto(APP_PATH);
  // The top bar renders as soon as the workspace mounts; the model tree waits
  // for a start to be picked (KOF-529).
  await expect(page.getByRole("banner")).toBeVisible();
}

// Open a gallery example and wait until its model is loaded. The tree shows
// before the example lands, and an entry chosen from it meanwhile (a study to
// add, say) is gone when the example's own selection replaces it.
export async function gotoExample(page: Page, id: string): Promise<void> {
  await page.goto(`${APP_PATH}?example=${id}`);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __kofemStore: { getState(): { nodes: unknown[] } };
            }
          ).__kofemStore.getState().nodes.length,
      ),
    )
    .toBeGreaterThan(0);
}

// Leave the start screen for an empty analysis: the Geometry panel opens on
// its import cards.
export async function startEmptyAnalysis(page: Page): Promise<void> {
  await page
    .getByTestId("start-screen")
    .getByRole("button", { name: "New empty analysis" })
    .click();
  await expect(page.getByTestId("panel-title")).toHaveText("Add geometry");
}

// Open the app and import a STEP file via the Geometry panel's import card.
export async function importStep(page: Page, stepFile: string): Promise<void> {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page
    .locator('input[type="file"][accept=".stp,.step"]')
    .setInputFiles(stepFile);
  // Tessellation done → the mesh controls (and "Generate mesh") appear.
  await expect(
    page.getByRole("button").filter({ hasText: "Generate mesh" }),
  ).toBeVisible();

  const stepErr = page.getByTestId("step-error");
  if (await stepErr.isVisible()) {
    throw new Error(`STEP import failed: ${await stepErr.textContent()}`);
  }
}

// Open the app and import an IGES file via the Geometry panel's import card.
export async function importIges(page: Page, igesFile: string): Promise<void> {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await page
    .locator('input[type="file"][accept=".igs,.iges"]')
    .setInputFiles(igesFile);
  // Tessellation done → the mesh controls (and "Generate mesh") appear.
  await expect(
    page.getByRole("button").filter({ hasText: "Generate mesh" }),
  ).toBeVisible();

  const stepErr = page.getByTestId("step-error");
  if (await stepErr.isVisible()) {
    throw new Error(`IGES import failed: ${await stepErr.textContent()}`);
  }
}
