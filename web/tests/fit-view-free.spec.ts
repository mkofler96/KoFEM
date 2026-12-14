// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The view frames the deformed result in the part of the view nothing covers
// (KOF-631). After solving, the axial bar drawn at its automatic deformation
// scale reached past the edge of the view; and Fit view centred its bounding
// sphere, which drew the isometric bar about 80 px right of the centre. Now
// the view is fitted once the result is drawn, and Fit view centres the
// picture in the rectangle the colour bar, the axis gizmo and the Fit view
// button leave free.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import {
  drawnPositions,
  freeViewRect,
  type Point,
  projectPoints,
  viewportBox,
} from "./fixtures/viewport";
import type { PixelRect } from "../src/lib/viewFit";

async function solve(page: Page, id: string): Promise<void> {
  await page.goto(`/app/?example=${id}`);
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

// The pixel bounds of the drawn, deformed result surface.
async function drawnBounds(page: Page): Promise<PixelRect> {
  const flat = await drawnPositions(page, "result-surface");
  const points: Point[] = [];
  for (let i = 0; i < flat.length; i += 3)
    points.push([flat[i], flat[i + 1], flat[i + 2]]);
  const screen = await projectPoints(page, points);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of screen) {
    if (p === null) throw new Error("a drawn point lies behind the camera");
    xs.push(p.x);
    ys.push(p.y);
  }
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}

function expectInside(inner: PixelRect, outer: PixelRect): void {
  expect(inner.left).toBeGreaterThanOrEqual(outer.left);
  expect(inner.top).toBeGreaterThanOrEqual(outer.top);
  expect(inner.right).toBeLessThanOrEqual(outer.right);
  expect(inner.bottom).toBeLessThanOrEqual(outer.bottom);
}

test("after solving, the deformed bar is in view, clear of the overlays @pipeline", async ({
  page,
}) => {
  await solve(page, "axial-bar");
  expectInside(await drawnBounds(page), await freeViewRect(page));
});

test("Fit view centres the deformed bar in the free part of the view @pipeline", async ({
  page,
}) => {
  await solve(page, "axial-bar");
  await page.getByRole("button", { name: "Fit View" }).click();
  const drawn = await drawnBounds(page);
  const free = await freeViewRect(page);
  expectInside(drawn, free);
  expect(
    Math.abs((drawn.left + drawn.right - free.left - free.right) / 2),
  ).toBeLessThan(2);
  expect(
    Math.abs((drawn.top + drawn.bottom - free.top - free.bottom) / 2),
  ).toBeLessThan(2);
});

test("after solving, a 2D plate with a hole is in view @pipeline", async ({
  page,
}) => {
  await solve(page, "plate-with-hole-2d");
  expectInside(await drawnBounds(page), await freeViewRect(page));
});
