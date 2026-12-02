// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Supports, loads, ties and couplings are deleted straight from the model tree
// (KOF-423): hovering an entry shows a delete button at the row's end, so the
// user need not open the object first. Interfaces come from the geometry:
// their row removes and restores the bond (interface-delete.spec.ts).
// Deleting the entry the panel shows sends the panel back to "Boundary
// conditions / Add". Every delete asks first, until the user ticks "Don't ask
// again" for the rest of the session.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";

function groupIds(page: Page): Promise<{ bc: number[]; load: number[] }> {
  return page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            bcGroups: { id: number }[];
            loadGroups: { id: number }[];
          };
        };
      }
    ).__kofemStore.getState();
    return {
      bc: st.bcGroups.map((g) => g.id),
      load: st.loadGroups.map((g) => g.id),
    };
  });
}

const bcEntry = (page: Page) => page.locator('[data-testid^="tree-bc-"]');
const loadEntry = (page: Page) => page.locator('[data-testid^="tree-load-"]');
const bcDelete = (page: Page) =>
  page.locator('[data-testid^="tree-delete-bc-"]');
const confirmDialog = (page: Page) =>
  page.getByRole("dialog", { name: /^Delete / });

async function confirmDelete(page: Page): Promise<void> {
  await confirmDialog(page).getByRole("button", { name: "Delete" }).click();
  await expect(confirmDialog(page)).toHaveCount(0);
}

test("hovering a support shows its delete button, which deletes only that support", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  const [loadId] = (await groupIds(page)).load;

  await expect(bcDelete(page)).toHaveCSS("opacity", "0");
  await bcEntry(page).hover();
  await expect(bcDelete(page)).toHaveCSS("opacity", "1");
  await expect(bcDelete(page)).toHaveAttribute(
    "aria-label",
    "Delete Support 1",
  );

  await bcDelete(page).click();
  await confirmDelete(page);
  await expect(bcEntry(page)).toHaveCount(0);
  await expect(loadEntry(page)).toHaveText("Load 1");
  expect(await groupIds(page)).toEqual({ bc: [], load: [loadId] });
});

test("the delete cross sits inside the row's highlight, also while it is hovered", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  const unhovered = await bcEntry(page).evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );

  await bcEntry(page).hover();
  const row = await bcEntry(page).boundingBox();
  const cross = await bcDelete(page).boundingBox();
  if (!row || !cross) throw new Error("tree row or delete cross not laid out");
  expect(cross.x).toBeGreaterThanOrEqual(row.x);
  expect(cross.x + cross.width).toBeLessThanOrEqual(row.x + row.width);
  expect(cross.y).toBeGreaterThanOrEqual(row.y);
  expect(cross.y + cross.height).toBeLessThanOrEqual(row.y + row.height);

  // Moving onto the cross keeps the row highlighted around it.
  await bcDelete(page).hover();
  await expect(bcEntry(page)).not.toHaveCSS("background-color", unhovered);
});

test("deleting the open entry sends the panel back to Add", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await loadEntry(page).click();
  await expect(page.getByTestId("panel-title")).toHaveText("Load 1");

  await loadEntry(page).hover();
  await page.locator('[data-testid^="tree-delete-load-"]').click();
  await confirmDelete(page);
  await expect(loadEntry(page)).toHaveCount(0);
  await expect(page.getByTestId("panel-title")).toHaveText(
    "Add boundary condition",
  );
  await expect(page.getByTestId("add-boundary-bc")).toBeVisible();
});

test("a delete asks first, and Cancel keeps the support", async ({ page }) => {
  await bootstrapCantilever(page);
  await bcEntry(page).hover();
  await bcDelete(page).click();

  const dialog = confirmDialog(page);
  await expect(dialog).toHaveAccessibleName("Delete Support 1?");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bcEntry(page)).toHaveText("Support 1");

  // Escape cancels too.
  await bcEntry(page).hover();
  await bcDelete(page).click();
  await page.keyboard.press("Escape");
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(bcEntry(page)).toHaveText("Support 1");
});

test("ticking Don't ask again deletes without asking for the rest of the session", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await bcEntry(page).hover();
  await bcDelete(page).click();
  await confirmDialog(page)
    .getByRole("checkbox", { name: "Don't ask again this session" })
    .check();
  await confirmDelete(page);
  await expect(bcEntry(page)).toHaveCount(0);

  // The next delete, from the panel this time, goes straight through.
  await loadEntry(page).click();
  await page.getByTitle("Delete load").click();
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(loadEntry(page)).toHaveCount(0);

  // A reload starts a new session, which asks again.
  await bootstrapCantilever(page);
  await bcEntry(page).hover();
  await bcDelete(page).click();
  await expect(confirmDialog(page)).toBeVisible();
});

test("deleting from the panel asks too", async ({ page }) => {
  await bootstrapCantilever(page);
  await bcEntry(page).click();
  await page.getByTitle("Delete BC").click();
  await expect(confirmDialog(page)).toHaveAccessibleName("Delete Support 1?");
  await confirmDelete(page);
  await expect(bcEntry(page)).toHaveCount(0);
});

test("only boundary objects get a delete button", async ({ page }) => {
  await bootstrapCantilever(page);
  await expect(page.locator('[data-testid^="tree-delete-"]')).toHaveCount(2);
  await expect(
    page.locator('[data-testid^="tree-delete-material-"]'),
  ).toHaveCount(0);
  await expect(page.locator('[data-testid^="tree-delete-mesh-"]')).toHaveCount(
    0,
  );
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("the delete button shows without hovering", async ({ page }) => {
    await bootstrapCantilever(page);
    await page.getByRole("button", { name: "Show panel" }).click();
    await expect(bcDelete(page)).toHaveCSS("opacity", "1");
  });
});
