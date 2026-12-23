// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-573: every model tree row carries its eye and its delete cross in the
// same place, at the row's right end inside its highlight. They show while the
// row is hovered, focused or selected, and always on a touch screen; a hidden
// row keeps its crossed eye. Bodies have only the eye, materials only the
// cross, and every row the user made can be deleted from the tree.

import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./coverage";

type Store = {
  getState(): {
    bcGroups: { id: number }[];
    loadGroups: { id: number }[];
    materials: { id: number }[];
    properties: { id: number; materialId: number }[];
    studies: { id: number }[];
    createMaterial(m: object): void;
    setRegionMaxElementSize(propertyId: number, size: string): void;
  };
};

async function openTiedCantilever(page: Page) {
  await page.goto("/app/?example=tie-cantilever");
  await page.waitForFunction(
    () =>
      (window as unknown as { __kofemStore?: Store }).__kofemStore?.getState()
        .bcGroups.length,
  );
  return page.evaluate(() => {
    const store = (window as unknown as { __kofemStore: Store }).__kofemStore;
    store.getState().createMaterial({
      name: "Aluminium",
      young: 70000,
      poisson: 0.33,
      density: 2.7e-9,
      law: "linearElastic",
    });
    const state = store.getState();
    state.setRegionMaxElementSize(state.properties[0].id, "5");
    const used = state.properties[0].materialId;
    return {
      support: state.bcGroups[0].id,
      load: state.loadGroups[0].id,
      body: state.properties[0].id,
      usedMaterial: used,
      unusedMaterial: state.materials.find((m) => m.id !== used)?.id ?? -1,
      study: state.studies[0].id,
    };
  });
}

const row = (page: Page, kind: string, id: number) =>
  page.getByTestId(`tree-${kind}-${id}`);
const eye = (page: Page, kind: string, id: number) =>
  page.getByTestId(`tree-eye-${kind}-${id}`);
const cross = (page: Page, kind: string, id: number) =>
  page.getByTestId(`tree-delete-${kind}-${id}`);

async function deleteFromTree(page: Page, kind: string, id: number) {
  await row(page, kind, id).hover();
  await cross(page, kind, id).click();
  const dialog = page.getByRole("dialog", { name: /^Delete / });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, kind, id)).toHaveCount(0);
}

async function expectInside(button: Locator, entry: Locator) {
  const outer = await entry.boundingBox();
  const inner = await button.boundingBox();
  if (!outer || !inner) throw new Error("row or button not laid out");
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
}

test("a row's eye and cross show on hover, inside its highlight", async ({
  page,
}) => {
  const ids = await openTiedCantilever(page);
  const support = row(page, "bc", ids.support);
  await expect(eye(page, "bc", ids.support)).toHaveCSS("opacity", "0");
  await expect(cross(page, "bc", ids.support)).toHaveCSS("opacity", "0");

  await support.hover();
  await expect(eye(page, "bc", ids.support)).toHaveCSS("opacity", "1");
  await expect(cross(page, "bc", ids.support)).toHaveCSS("opacity", "1");
  await expectInside(eye(page, "bc", ids.support), support);
  await expectInside(cross(page, "bc", ids.support), support);
  // The eye comes first, the cross last.
  const eyeBox = await eye(page, "bc", ids.support).boundingBox();
  const crossBox = await cross(page, "bc", ids.support).boundingBox();
  if (!eyeBox || !crossBox) throw new Error("buttons not laid out");
  expect(eyeBox.x + eyeBox.width).toBeLessThanOrEqual(crossBox.x);

  // The selected row keeps its buttons without the pointer on it.
  await row(page, "load", ids.load).click();
  await page.mouse.move(0, 0);
  await expect(cross(page, "load", ids.load)).toHaveCSS("opacity", "1");

  // A hidden row keeps its crossed eye on show.
  await support.hover();
  await eye(page, "bc", ids.support).click();
  await page.mouse.move(0, 0);
  await expect(eye(page, "bc", ids.support)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(eye(page, "bc", ids.support)).toHaveCSS("opacity", "1");
  await expect(cross(page, "bc", ids.support)).toHaveCSS("opacity", "0");
});

test("a body has only an eye, a material only a cross while unused", async ({
  page,
}) => {
  const ids = await openTiedCantilever(page);
  await expect(eye(page, "body", ids.body)).toHaveCount(1);
  await expect(cross(page, "body", ids.body)).toHaveCount(0);

  await expect(eye(page, "material", ids.unusedMaterial)).toHaveCount(0);
  await expect(cross(page, "material", ids.unusedMaterial)).toHaveCount(1);
  await expect(cross(page, "material", ids.usedMaterial)).toHaveCount(0);
});

test("a material, a refinement and a study are deleted from the tree", async ({
  page,
}) => {
  const ids = await openTiedCantilever(page);
  await deleteFromTree(page, "material", ids.unusedMaterial);
  await deleteFromTree(page, "bodyRefinement", ids.body);

  // Deleting the open study sends the panel back to its group.
  await row(page, "study", ids.study).click();
  await deleteFromTree(page, "study", ids.study);
  await expect(page.getByTestId("panel-title")).not.toHaveText(/Static/);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("every row shows its buttons, large enough for a finger", async ({
    page,
  }) => {
    const ids = await openTiedCantilever(page);
    await page.getByRole("button", { name: "Show panel" }).click();
    const support = row(page, "bc", ids.support);
    await support.scrollIntoViewIfNeeded();
    for (const button of [
      eye(page, "bc", ids.support),
      cross(page, "bc", ids.support),
    ]) {
      await expect(button).toHaveCSS("opacity", "1");
      await expectInside(button, support);
      const box = await button.boundingBox();
      if (!box) throw new Error("button not laid out");
      expect(box.width).toBeGreaterThanOrEqual(32);
    }
  });
});
