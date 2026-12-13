// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Removing a material asks first, as deleting a load does, and the panel then
// shows a material that is left rather than an empty new-material form
// (KOF-628).

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";

const materialIds = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: { getState(): { materials: { id: number }[] } };
      }
    ).__kofemStore
      .getState()
      .materials.map((m) => m.id),
  );

async function addAluminium(page: Page): Promise<number> {
  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: {
          getState(): {
            addMaterial(m: {
              id: number;
              name: string;
              young: number;
              poisson: number;
              density: number;
            }): void;
          };
        };
      }
    ).__kofemStore
      .getState()
      .addMaterial({
        id: 2,
        name: "Aluminium",
        young: 70000,
        poisson: 0.33,
        density: 2.7e-9,
      }),
  );
  return 2;
}

test("Remove material asks first, then opens a material that is left", async ({
  page,
}) => {
  await gotoApp(page);
  await startEmptyAnalysis(page);
  const id = await addAluminium(page);
  await page.getByTestId(`tree-material-${id}`).click();
  const title = page.getByTestId("panel-title");
  await expect(title).toHaveText("Aluminium");

  const dialog = page.getByRole("dialog", { name: /^Delete / });
  await page.getByRole("button", { name: "Remove material" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await materialIds(page)).toEqual([1, id]);

  await page.getByRole("button", { name: "Remove material" }).click();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await materialIds(page)).toEqual([1]);
  await expect(title).not.toHaveText("New material");
  await expect(page.getByTestId("tree-material-1")).toHaveAttribute(
    "aria-current",
    "true",
  );
});
