// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-539: an eye on every Boundary conditions row hides that support, load,
// tie, contact or coupling in the viewport, like the eye on a body. A hidden
// row stays listed, greyed out. Hiding is display only: the solve still uses
// every support and load.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { drawnObjects } from "./fixtures/viewport";

type Store = {
  getState(): {
    bcGroups: { id: number }[];
    loadGroups: { id: number }[];
    tieGroups: { id: number }[];
    result: { displacements: Float64Array } | null;
  };
};

async function openExample(page: Page, id: string): Promise<void> {
  await page.goto(`/app/?example=${id}`);
  // On a phone the tree waits in the closed drawer, so the store says when
  // the model is in.
  await page.waitForFunction(
    () =>
      (window as unknown as { __kofemStore?: Store }).__kofemStore?.getState()
        .bcGroups.length,
  );
}

function groupIds(
  page: Page,
  kind: "bcGroups" | "loadGroups" | "tieGroups",
): Promise<number[]> {
  return page.evaluate((k) => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return state[k].map((g) => g.id);
  }, kind);
}

// The largest nodal displacement magnitude of the solved model.
function peakDisplacement(page: Page): Promise<number> {
  return page.evaluate(() => {
    const { result } = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    if (!result) throw new Error("the model is not solved");
    const disp = result.displacements;
    let peak = 0;
    for (let i = 0; i < disp.length; i += 3)
      peak = Math.max(peak, Math.hypot(disp[i], disp[i + 1], disp[i + 2]));
    return peak;
  });
}

async function solve(page: Page): Promise<void> {
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

// Click a row's eye and check the row says what it now is.
async function toggleEye(
  page: Page,
  kind: string,
  id: number,
  hidden: boolean,
): Promise<void> {
  const eye = page.getByTestId(`tree-eye-${kind}-${id}`);
  await eye.click();
  await expect(eye).toHaveAttribute("aria-pressed", String(hidden));
  await expect(eye).toHaveAccessibleName(
    new RegExp(`^${hidden ? "Show" : "Hide"} `),
  );
  const row = page.getByTestId(`tree-${kind}-${id}`);
  if (hidden) await expect(row).toHaveClass(/nodeDimmed/);
  else await expect(row).not.toHaveClass(/nodeDimmed/);
}

test("hiding the tied cylinder's supports leaves its pressure and tie in view", async ({
  page,
}) => {
  await openExample(page, "tie-lame-cylinder");
  const supports = await groupIds(page, "bcGroups");
  const [pressure] = await groupIds(page, "loadGroups");
  const [tie] = await groupIds(page, "tieGroups");
  // The boundary conditions step draws what the model is set up with.
  await page.getByTestId(`tree-load-${pressure}`).click();

  // One cone per supported node (945 on this model) covers the rest.
  expect(await drawnObjects(page, "bc-marker")).toBe(945);
  expect(await drawnObjects(page, "load-arrow")).toBe(1);
  const tieLinks = await drawnObjects(page, "tie-links");
  expect(tieLinks).toBe(1);

  for (const id of supports) await toggleEye(page, "bc", id, true);
  expect(await drawnObjects(page, "bc-marker")).toBe(0);
  expect(await drawnObjects(page, "bc-face")).toBe(0);
  expect(await drawnObjects(page, "load-arrow")).toBe(1);
  expect(await drawnObjects(page, "tie-links")).toBe(tieLinks);

  // Each support keeps its own eye.
  await toggleEye(page, "bc", supports[0], false);
  expect(await drawnObjects(page, "bc-marker")).toBeGreaterThan(0);
  expect(await drawnObjects(page, "bc-marker")).toBeLessThan(945);

  await toggleEye(page, "load", pressure, true);
  expect(await drawnObjects(page, "load-arrow")).toBe(0);
  expect(await drawnObjects(page, "load-face")).toBe(0);

  await toggleEye(page, "tie", tie, true);
  expect(await drawnObjects(page, "tie-links")).toBe(0);
  expect(await drawnObjects(page, "tie-surface")).toBe(0);

  await toggleEye(page, "tie", tie, false);
  expect(await drawnObjects(page, "tie-links")).toBe(tieLinks);
});

test("the plate with a hole shows its part once the support is hidden, until another model opens", async ({
  page,
}) => {
  await openExample(page, "plate-with-hole");
  const supports = await groupIds(page, "bcGroups");
  await page.getByTestId(`tree-bc-${supports[0]}`).click();
  const cones = await drawnObjects(page, "bc-marker");
  expect(cones).toBe(2540);

  for (const id of supports) await toggleEye(page, "bc", id, true);
  expect(await drawnObjects(page, "bc-marker")).toBe(0);

  // Not saved with the model: the next model opens with every row shown.
  await openExample(page, "plate-with-hole");
  await page.getByTestId(`tree-bc-${supports[0]}`).click();
  await expect(page.getByTestId(`tree-eye-bc-${supports[0]}`)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(await drawnObjects(page, "bc-marker")).toBe(cones);
});

test("a hidden pressure still loads the tied cylinder @pipeline", async ({
  page,
}) => {
  await openExample(page, "tie-lame-cylinder");
  await solve(page);
  const shown = await peakDisplacement(page);
  expect(shown).toBeGreaterThan(0);

  const [pressure] = await groupIds(page, "loadGroups");
  await page.getByTestId(`tree-load-${pressure}`).click();
  await toggleEye(page, "load", pressure, true);
  for (const id of await groupIds(page, "bcGroups"))
    await toggleEye(page, "bc", id, true);

  await page.locator('[data-testid^="tree-study-"]').first().click();
  await solve(page);
  // The pressure is the cylinder's only load: dropped from the solve, it
  // would leave the model at rest.
  expect(await peakDisplacement(page)).toBeCloseTo(shown, 12);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the eye is in the drawer's tree, next to the delete cross", async ({
    page,
  }) => {
    await openExample(page, "tie-lame-cylinder");
    await page.getByRole("button", { name: "Show panel" }).click();
    const [support] = await groupIds(page, "bcGroups");
    const eye = page.getByTestId(`tree-eye-bc-${support}`);
    const cross = page.getByTestId(`tree-delete-bc-${support}`);
    // The drawer's tree scrolls on its own, above the panel.
    await eye.scrollIntoViewIfNeeded();
    await expect(eye).toBeInViewport();
    await expect(cross).toBeVisible();
    const eyeBox = await eye.boundingBox();
    const crossBox = await cross.boundingBox();
    if (!eyeBox || !crossBox)
      throw new Error("the row's buttons are not laid out");
    // Side by side, not on top of each other, and big enough for a finger.
    expect(crossBox.x + crossBox.width).toBeLessThanOrEqual(eyeBox.x);
    expect(eyeBox.width).toBeGreaterThanOrEqual(32);
    await toggleEye(page, "bc", support, true);
  });
});
