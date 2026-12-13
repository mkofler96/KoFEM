// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results marks what must not be taken as it is (KOF-631): a safety factor
// below 1 and a displacement larger than the part, each with a ⚠ whose hint
// says why. A factor of 0.934 read like a safe one, and a deflection of
// 9.5e8 mm on a 200 mm part came with no hint.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";

async function solveAxialBar(page: Page): Promise<void> {
  await page.goto("/app/?example=axial-bar");
  await expect(page.locator("nav")).toBeVisible();
  await solveAgain(page);
}

async function solveAgain(page: Page): Promise<void> {
  await page.getByTestId("tree-study-1").click();
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

// Change the steel's yield strength or Young's modulus in its editor.
async function editSteel(
  page: Page,
  change: { yield?: string; young?: string },
): Promise<void> {
  await page.getByTestId("tree-material-1").click();
  if (change.yield !== undefined)
    await page.getByTestId("material-yield").fill(change.yield);
  if (change.young !== undefined)
    await page
      .getByText("E (MPa)", { exact: true })
      .locator("..")
      .locator("input")
      .fill(change.young);
  await page.getByRole("button", { name: "Save", exact: true }).click();
}

test("a safety factor below 1 is marked, one above 1 is not @pipeline", async ({
  page,
}) => {
  await solveAxialBar(page);
  // σ = P / A = 100 MPa: a factor of about 0.9 against 90 MPa.
  await editSteel(page, { yield: "90" });
  await page.getByTestId("tree-plot-1").click();
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  const mark = page.getByTestId("safety-factor-p99-model-unsafe");
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute(
    "title",
    "Below 1: the stress exceeds the material’s yield strength.",
  );

  await editSteel(page, { yield: "250" });
  await page.getByTestId("tree-plot-1").click();
  await expect(page.getByTestId("safety-factor-p99-model")).toBeVisible();
  await expect(page.getByTestId("safety-factor-p99-model-unsafe")).toHaveCount(
    0,
  );
  await expect(page.getByTestId("safety-factor-max-model-unsafe")).toHaveCount(
    0,
  );
});

test("a displacement larger than the part is marked @pipeline", async ({
  page,
}) => {
  await solveAxialBar(page);
  // 0.47 mm on the 1000 mm bar: nothing to mark.
  await expect(page.getByTestId("probe-value-max")).toBeVisible();
  await expect(page.getByTestId("probe-warning-max")).toHaveCount(0);

  // E = 50 MPa stretches it by about 2000 mm: no small displacement.
  await editSteel(page, { young: "50" });
  await solveAgain(page);
  const mark = page.getByTestId("probe-warning-max");
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute("title", /^Larger than the part/);
});
