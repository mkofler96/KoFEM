// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import fs from "fs";
import path from "path";
import { expect, type Page } from "@playwright/test";
import { SMALL_SCREEN_QUERY } from "../../src/store/viewSlice";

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

// The model store is created with the workspace, which loads once the app's
// language has arrived (main.tsx); a test that reads the store right after
// opening the page waits for it first.
export async function waitForStore(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    Boolean((window as unknown as { __kofemStore?: unknown }).__kofemStore),
  );
}

// Open a gallery example and wait until its model is loaded. The tree shows
// before the example lands, and an entry chosen from it meanwhile (a study to
// add, say) is gone when the example's own selection replaces it.
export async function gotoExample(page: Page, id: string): Promise<void> {
  await page.goto(`${APP_PATH}?example=${id}`);
  await waitForStore(page);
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

// The parts of the model store a test waits on around meshing.
interface MeshWindow {
  __kofemStore: {
    getState(): {
      elements: unknown[];
      isMeshing: boolean;
      stepBytes: Uint8Array | null;
    };
  };
  __markedElements?: unknown[];
}

export interface MeshState {
  elements: number;
  meshing: boolean;
  // The geometry an opened example restores after its mesh, which a re-mesh
  // needs.
  geometryLoaded: boolean;
  // Still the mesh markMesh saw. A re-mesh replaces it even when the element
  // count comes out the same, so this, not the count, says one finished.
  marked: boolean;
}

export function meshState(page: Page): Promise<MeshState> {
  return page.evaluate(() => {
    const win = window as unknown as MeshWindow;
    const st = win.__kofemStore.getState();
    return {
      elements: st.elements.length,
      meshing: st.isMeshing,
      geometryLoaded: (st.stepBytes?.length ?? 0) > 0,
      marked: st.elements === win.__markedElements,
    };
  });
}

export async function markMesh(page: Page): Promise<void> {
  await page.evaluate(() => {
    const win = window as unknown as MeshWindow;
    win.__markedElements = win.__kofemStore.getState().elements;
  });
}

// Change an opened example through its Solve panel, so it holds unsaved work
// (KOF-619).
export async function changeExample(page: Page): Promise<void> {
  await page.getByTestId("large-deformation").check();
}

// Leave the start screen for an empty analysis: the Geometry panel opens on
// its import cards. Small screens keep the start panel in the closed drawer.
export async function startEmptyAnalysis(page: Page): Promise<void> {
  const small = await page.evaluate(
    (query) => window.matchMedia(query).matches,
    SMALL_SCREEN_QUERY,
  );
  if (small) await page.getByRole("button", { name: "Show panel" }).click();
  await page.getByTestId("start-tile-new").click();
  await expect(page.getByTestId("panel-title")).toBeVisible();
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
