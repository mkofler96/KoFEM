// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A CAD file whose faces do not close into a solid (KOF-669): the Mesh panel
// says so right after the import, the view marks the open edges, and a gap
// smaller than the smallest element can be closed.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { fixturePath, importIges } from "./fixtures/app";
import { drawnSegments } from "./fixtures/viewport";

const generate = (page: Page) => page.getByTestId("mesh-generate");
const openEdges = (page: Page) => drawnSegments(page, "open-edges");

test("a small gap is reported, closed and meshed @pipeline", async ({
  page,
}) => {
  await importIges(page, fixturePath("plate_surfaces_gap.igs"));
  await expect(page.getByTestId("open-surface-warning")).toContainText(
    "0.02 mm apart",
  );
  await expect.poll(() => openEdges(page)).toBeGreaterThan(0);
  await expect(generate(page)).toBeDisabled();

  await page.getByTestId("close-gaps").click();
  await expect(page.getByTestId("open-surface-card")).toHaveCount(0);
  await expect.poll(() => openEdges(page)).toBe(0);

  await page.getByTestId("max-element-size").fill("6");
  await generate(page).click();
  await expect(generate(page)).toContainText("Regenerate mesh");
  await expect(page.getByTestId("meshing-error")).toHaveCount(0);
});

test("closing a gap can be undone", async ({ page }) => {
  await importIges(page, fixturePath("plate_surfaces_gap.igs"));
  await page.getByTestId("close-gaps").click();
  await expect(generate(page)).toBeEnabled();

  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: { getState(): { undoGeometryEdit(): void } };
      }
    ).__kofemStore
      .getState()
      .undoGeometryEdit(),
  );
  await expect(page.getByTestId("open-surface-warning")).toBeVisible();
  await expect(generate(page)).toBeDisabled();
});

test("a gap wider than the smallest element is not offered for closing", async ({
  page,
}) => {
  await importIges(page, fixturePath("plate_surfaces_gap.igs"));
  await expect(page.getByTestId("close-gaps")).toBeVisible();
  await page.getByTestId("min-element-size").fill("0.01");
  await expect(page.getByTestId("close-gaps")).toHaveCount(0);
  await expect(page.getByTestId("open-surface-warning")).toContainText(
    "Close it in CAD",
  );
});

test("a missing face is marked and sent back to CAD", async ({ page }) => {
  await importIges(page, fixturePath("plate_surfaces_open.igs"));
  await expect(page.getByTestId("open-surface-warning")).toContainText(
    "Close it in CAD",
  );
  await expect(page.getByTestId("close-gaps")).toHaveCount(0);
  await expect.poll(() => openEdges(page)).toBeGreaterThan(0);
  await expect(generate(page)).toBeDisabled();
});
