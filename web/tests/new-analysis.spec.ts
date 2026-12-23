// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import { changeExample, gotoApp } from "./fixtures/app";

// Coverage for the TopBar "New analysis" button (issue #189): it confirms with
// the user when work would be lost, then resets the store to a fresh session.

type StoreSnapshot = {
  modelName: string;
  nodes: number;
  elements: number;
  hasResult: boolean;
  hasStarted: boolean;
  mode: string;
  bcGroups: number;
  loadGroups: number;
};

function readStore(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            modelName: string;
            nodes: unknown[];
            elements: unknown[];
            result: unknown;
            hasStarted: boolean;
            mode: string;
            bcGroups: unknown[];
            loadGroups: unknown[];
          };
        };
      }
    ).__kofemStore.getState();
    return {
      modelName: state.modelName,
      nodes: state.nodes.length,
      elements: state.elements.length,
      hasResult: state.result !== null,
      hasStarted: state.hasStarted,
      mode: state.mode,
      bcGroups: state.bcGroups.length,
      loadGroups: state.loadGroups.length,
    } satisfies StoreSnapshot;
  });
}

// Load an example so the store carries a full analysis to discard.
async function loadExample(page: import("@playwright/test").Page) {
  await page.goto("/app/?example=axial-bar");
  await expect(page.locator("nav")).toBeVisible();
  await expect
    .poll(async () => (await readStore(page)).nodes)
    .toBeGreaterThan(0);
}

test("New analysis confirms, then clears the loaded analysis", async ({
  page,
}) => {
  await loadExample(page);
  await changeExample(page);

  let dialogMessage = "";
  page.on("dialog", async (dialog) => {
    dialogMessage = dialog.message();
    await dialog.accept();
  });

  await page.getByRole("button", { name: "New analysis" }).click();

  expect(dialogMessage).toContain("Start a new analysis?");
  const snapshot = await readStore(page);
  expect(snapshot).toEqual({
    modelName: "",
    nodes: 0,
    elements: 0,
    hasResult: false,
    hasStarted: false,
    mode: "geometry",
    bcGroups: 0,
    loadGroups: 0,
  } satisfies StoreSnapshot);

  // Back to a fresh workspace: Untitled crumb and the start screen.
  await expect(page.getByText("Untitled")).toBeVisible();
  await expect(page.getByTestId("start-screen")).toBeVisible();
});

test("dismissing the confirm keeps the current analysis", async ({ page }) => {
  await loadExample(page);
  await changeExample(page);

  page.on("dialog", async (dialog) => {
    await dialog.dismiss();
  });
  await page.getByRole("button", { name: "New analysis" }).click();

  // The example opens ready to run (KOF-322): its mesh, support, load and
  // study must all still be there.
  const snapshot = await readStore(page);
  expect(snapshot.nodes).toBeGreaterThan(0);
  expect(snapshot.modelName).toBe("Axial bar in tension");
  expect(snapshot.mode).toBe("solve");
  expect(snapshot.bcGroups).toBe(1);
  expect(snapshot.loadGroups).toBe(1);
});

test("with an empty workspace no confirmation is asked", async ({ page }) => {
  await gotoApp(page);

  let dialogFired = false;
  page.on("dialog", async (dialog) => {
    dialogFired = true;
    await dialog.accept();
  });

  await page.getByRole("button", { name: "New analysis" }).click();

  expect(dialogFired).toBe(false);
  expect((await readStore(page)).nodes).toBe(0);
});

test("an unchanged example is closed without a confirmation", async ({
  page,
}) => {
  await loadExample(page);
  page.on("dialog", (dialog) => {
    throw new Error(`unexpected dialog: ${dialog.message()}`);
  });
  await page.getByRole("button", { name: "New analysis" }).click();
  await expect(page.getByTestId("start-screen")).toBeVisible();
  expect((await readStore(page)).nodes).toBe(0);
});
