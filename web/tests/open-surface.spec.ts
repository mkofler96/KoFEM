// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A CAD file whose faces do not close into a solid (KOF-669): the Mesh panel
// says so right after the import, the view marks the open edges, and a gap
// smaller than the smallest element can be closed.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { fixturePath, importIges } from "./fixtures/app";
import { drawnObjects, drawnSegments } from "./fixtures/viewport";

const generate = (page: Page) => page.getByTestId("mesh-generate");
const leftOut = (page: Page) => drawnObjects(page, "left-out-faces");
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

test("a failed repair says why and can be dismissed by name", async ({
  page,
}) => {
  await importIges(page, fixturePath("plate_surfaces_gap.igs"));
  await expect(page.getByTestId("close-gaps")).toBeVisible();
  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: { setState(state: { stepBytes: null }): void };
      }
    ).__kofemStore.setState({ stepBytes: null }),
  );
  await page.getByTestId("close-gaps").click();
  const error = page.getByTestId("open-surface-error");
  await expect(error).toBeVisible();
  await error.getByRole("button", { name: "Close", exact: true }).click();
  await expect(error).toHaveCount(0);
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
  await expect.poll(() => openEdges(page)).toBeGreaterThan(0);
  // Nor with elements larger than the hole.
  await page.getByTestId("max-element-size").fill("60");
  await page.getByTestId("min-element-size").fill("50");
  await expect(page.getByTestId("min-element-size")).toHaveValue("50");
  await expect(page.getByTestId("close-gaps")).toHaveCount(0);
  await expect(generate(page)).toBeDisabled();
});

test("a missing face of one body leaves the other to be meshed @pipeline", async ({
  page,
}) => {
  await importIges(page, fixturePath("closed_box_and_open_box.igs"));
  await expect(page.getByTestId("open-surface-warning")).toContainText(
    "left out",
  );
  await expect(page.getByTestId("close-gaps")).toHaveCount(0);
  await expect.poll(() => leftOut(page)).toBe(1);

  await page.getByTestId("max-element-size").fill("6");
  await generate(page).click();
  await expect(generate(page)).toContainText("Regenerate mesh");
  await expect(page.getByTestId("open-surface-warning")).toContainText(
    "left out",
  );
});

test("closing the gap of one body adds it and keeps the other's material", async ({
  page,
}) => {
  await importIges(page, fixturePath("closed_box_and_gap_box.igs"));
  await expect.poll(() => leftOut(page)).toBe(1);
  const bodies = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __kofemStore: {
            getState(): { properties: { id: number; materialId: number }[] };
          };
        }
      ).__kofemStore
        .getState()
        .properties.map(({ id, materialId }) => ({ id, materialId })),
    );
  const [closed] = await bodies();
  await page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            createMaterial(material: Record<string, unknown>): number;
            assignBodyMaterial(body: number, material: number): void;
          };
        };
      }
    ).__kofemStore.getState();
    state.assignBodyMaterial(
      1,
      state.createMaterial({
        name: "Aluminium",
        young: 70000,
        poisson: 0.33,
        density: 2.7e-9,
      }),
    );
  });
  const [assigned] = await bodies();
  expect(assigned.materialId).not.toBe(closed.materialId);

  await page.getByTestId("close-gaps").click();
  await expect(page.getByTestId("open-surface-card")).toHaveCount(0);
  await expect.poll(() => leftOut(page)).toBe(0);
  expect(await bodies()).toEqual([
    assigned,
    { id: 2, materialId: closed.materialId },
  ]);
});
