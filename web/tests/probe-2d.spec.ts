// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A probe typed at a point on a 2D model asks only for the coordinates in its
// plane (KOF-631): the plate with a hole lies in the plane z = 1, so x and y
// name a point of it and the plane gives z.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { viewportBox } from "./fixtures/viewport";
import { GIZMO_MARGIN } from "../src/components/viewport/viewCovers";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const overlaps = (a: Box, b: Box) =>
  Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) &&
  Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);

async function boxOf(page: Page, testId: string): Promise<Box> {
  const box = await page.getByTestId(testId).boundingBox();
  if (box === null) throw new Error(`${testId} is not shown`);
  return box;
}

test("a probe on a 2D model asks for x and y, not z @pipeline", async ({
  page,
}) => {
  await page.goto("/app/?example=plate-with-hole-2d");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();

  await expect(page.getByTestId("probe-at-x")).toBeVisible();
  await expect(page.getByTestId("probe-at-y")).toBeVisible();
  await expect(page.getByTestId("probe-at-z")).toHaveCount(0);

  // The hole's edge on the symmetry line x = 0, where the stress peaks.
  await page.getByTestId("probe-at-x").fill("0");
  await page.getByTestId("probe-at-y").fill("10");
  await page.getByTestId("probe-at-add").click();
  await expect(page.getByTestId("probe-at-error")).toHaveCount(0);
  await expect(page.getByTestId("probe-row-1")).toBeVisible();
  const point = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: {
            getState(): { probes: { point: number[] }[] };
          };
        }
      ).__kofemStore.getState().probes[0].point,
  );
  expect(point).toEqual([0, 10, 1]);
});

test("the Max, Min and probe labels keep clear of each other and the overlays @pipeline", async ({
  page,
}) => {
  await page.goto("/app/?example=plate-with-hole-2d");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  // A probe right at the Max marker, as the hands-on test placed one; put
  // there directly, as this is about where the labels go.
  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: {
          getState(): { addProbeAt(point: [number, number, number]): void };
        };
      }
    ).__kofemStore
      .getState()
      .addProbeAt([0, 10, 1]),
  );
  await expect(page.getByTestId("probe-label-1")).toBeVisible();
  await page.getByRole("button", { name: "Fit View" }).click();

  const canvas = await viewportBox(page);
  const labels = await Promise.all(
    ["probe-label-max", "probe-label-min", "probe-label-1"].map((id) =>
      boxOf(page, id),
    ),
  );
  const covers = [
    await boxOf(page, "colorbar"),
    {
      x: canvas.x + canvas.width - 2 * GIZMO_MARGIN,
      y: canvas.y + canvas.height - 2 * GIZMO_MARGIN,
      width: 2 * GIZMO_MARGIN,
      height: 2 * GIZMO_MARGIN,
    },
  ];
  labels.forEach((label, i) => {
    expect(label.x).toBeGreaterThanOrEqual(canvas.x);
    expect(label.y).toBeGreaterThanOrEqual(canvas.y);
    expect(label.x + label.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    expect(label.y + label.height).toBeLessThanOrEqual(
      canvas.y + canvas.height,
    );
    for (const cover of covers) expect(overlaps(label, cover)).toBe(false);
    for (const other of labels.slice(i + 1))
      expect(overlaps(label, other)).toBe(false);
  });
});
