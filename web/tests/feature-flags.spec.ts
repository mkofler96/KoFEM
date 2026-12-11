// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Feature flags (KOF-612): offered on dev only (the e2e build is a dev build),
// every one off until it is turned on in Settings. The first flag meshes
// single-solid STEP parts with netgen-rs, the Rust port of Netgen.

import { test, expect } from "./coverage";
import { fixturePath, gotoApp, importStep } from "./fixtures/app";
import { showRunLog } from "./fixtures/runLog";

const FLAG = "Mesh with netgen-rs";

async function openSettings(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Settings" }).click();
  return page.getByRole("group", { name: "Feature flags" });
}

test("Settings offers the dev-only feature flags, every one off", async ({
  page,
}) => {
  await gotoApp(page);
  const flags = await openSettings(page);
  await expect(flags.getByRole("checkbox", { name: FLAG })).not.toBeChecked();
});

test("a flag turned on stays on after a reload", async ({ page }) => {
  await gotoApp(page);
  await (
    await openSettings(page)
  )
    .getByRole("checkbox", { name: FLAG })
    .check();

  await page.reload();
  await expect(page.getByRole("banner")).toBeVisible();
  const flags = await openSettings(page);
  await expect(flags.getByRole("checkbox", { name: FLAG })).toBeChecked();
});

test("stored flags that cannot be read are reported, every flag off", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("kofem.featureFlags", "netgenRs"),
  );
  await gotoApp(page);
  const flags = await openSettings(page);
  await expect(flags.getByRole("alert")).toHaveText(
    "The stored feature flags could not be read, so every flag is off.",
  );
  await expect(flags.getByRole("checkbox", { name: FLAG })).not.toBeChecked();
});

async function turnOnNetgenRs(page: import("@playwright/test").Page) {
  await page.addInitScript(() =>
    localStorage.setItem("kofem.featureFlags", JSON.stringify(["netgenRs"])),
  );
}

test("with the flag on, a single-solid part is meshed by netgen-rs @pipeline", async ({
  page,
}) => {
  await turnOnNetgenRs(page);
  await importStep(page, fixturePath("tube.stp"));
  await page.getByRole("button", { name: /Generate mesh/ }).click();

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __kofemStore: { getState(): { elements: unknown[] } };
            }
          ).__kofemStore.getState().elements.length,
      ),
    )
    .toBeGreaterThan(0);
  await showRunLog(page);
  await expect(page.getByTestId("progress-log")).toContainText(
    "Volume mesh complete (netgen-rs)",
  );
});

test("with the flag on, an assembly is refused, naming netgen-rs @pipeline", async ({
  page,
}) => {
  await turnOnNetgenRs(page);
  await importStep(page, fixturePath("two_boxes.stp"));
  await page.getByRole("button", { name: /Generate mesh/ }).click();
  await expect(page.getByTestId("meshing-error")).toContainText(
    "netgen-rs meshes parts of one solid only",
  );
});
