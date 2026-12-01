// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fit view looks at a 2D model the way it is drawn (KOF-535): along the
// normal of its plane, with the plane's in-plane "up" axis up on screen. A 3D
// model keeps the isometric view. Each test turns the view away first, so the
// fit has to turn it back.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { importStepText } from "./fixtures/split";
import { openBody, openTree } from "./fixtures/tree";
import {
  dragViewport,
  drawnSegments,
  viewCamera,
  type Point,
} from "./fixtures/viewport";
import { plateWithHoleStep } from "../../examples/gallery/step-prism.mjs";

function expectNear(actual: Point, expected: Point, tolerance = 1e-6): void {
  for (let k = 0; k < 3; k++)
    expect(
      Math.abs(actual[k] - expected[k]),
      `[${actual.join(", ")}] against [${expected.join(", ")}]`,
    ).toBeLessThan(tolerance);
}

function loadedNodes(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { nodes: unknown[] } };
        }
      ).__kofemStore.getState().nodes.length,
  );
}

function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// Drag across the viewport from its middle by (dx, dy) pixels, and check the
// view turned.
async function turnView(page: Page, dx: number, dy: number): Promise<void> {
  const box = await page.locator("canvas").first().boundingBox();
  if (!box) throw new Error("the viewport canvas is not on the page");
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const before = await viewCamera(page);
  await dragViewport(page, middle, { x: middle.x + dx, y: middle.y + dy });
  const turned = await viewCamera(page);
  expect(dot(turned.direction, before.direction)).toBeLessThan(0.99);
}

// Open the example, then turn the view so it looks along neither the fit
// direction nor its old one.
async function openAndTurn(page: Page, example: string): Promise<void> {
  await page.goto(`/app/?example=${example}`);
  await expect.poll(() => loadedNodes(page)).toBeGreaterThan(0);
  await turnView(page, 150, 90);
}

test("Fit view looks straight at a 2D plane stress model @pipeline", async ({
  page,
}) => {
  // The quarter strip lies in the plane z = 1: frame u = x, v = y, normal +z.
  await openAndTurn(page, "plate-with-hole-2d");
  await page.getByRole("button", { name: "Fit View" }).click();
  const camera = await viewCamera(page);
  // The camera sits on the +z side and looks along −z; y is up on screen.
  expectNear(camera.direction, [0, 0, -1]);
  expectNear(camera.up, [0, 1, 0]);
});

test("Fit view keeps the isometric view for a 3D model @pipeline", async ({
  page,
}) => {
  await openAndTurn(page, "cantilever-beam");
  await page.getByRole("button", { name: "Fit View" }).click();
  const camera = await viewCamera(page);
  const s3 = 1 / Math.sqrt(3);
  const s6 = 1 / Math.sqrt(6);
  expectNear(camera.direction, [-s3, -s3, -s3]);
  // World y projected onto the screen: upright.
  expectNear(camera.up, [-s6, 2 * s6, -s6]);
});

// A vertical plane: the cut x = 25 mm through a 100 × 100 × 5 mm plate, clear
// of its hole. The engine's frame is u = y, v = z, normal +x, so the in-plane
// up axis is horizontal in the world. Fit view puts it up on screen, and a
// drag from that view turns about it, as about the world's vertical in 3D.
test("Fit view looks straight at a vertical cut plane, and the view still turns @pipeline", async ({
  page,
}) => {
  await importStepText(page, plateWithHoleStep(10, 50, 5, "Plate with a hole"));
  await openBody(page, 1);
  await page.getByTestId("body-type-1").selectOption("planeStress");
  await page.getByTestId("plane-basis-cut").click();
  await page.getByTestId("plane-cut-normal").selectOption("x");
  await page.getByTestId("plane-cut-offset-value").fill("25");
  await expect
    .poll(() => drawnSegments(page, "plane-cut-outline"))
    .toBeGreaterThan(0);
  await page.getByTestId("plane-cut-apply").click();
  await expect(page.getByTestId("body-plane-basis-1")).toHaveText(
    "Plane x = 25 mm",
  );
  // The plate is no prism along x: the thickness is the user's to give.
  await page.getByTestId("body-plane-thickness-1").fill("100");
  await openTree(page, "add-mesh");
  await page.getByTestId("max-element-size").fill("4");
  await page.getByTestId("mesh-generate").click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();

  await turnView(page, 150, 90);
  await page.getByRole("button", { name: "Fit View" }).click();
  const fitted = await viewCamera(page);
  expectNear(fitted.direction, [-1, 0, 0]);
  expectNear(fitted.up, [0, 0, 1]);

  // A sideways drag turns the view about z: it keeps looking level and z
  // stays up on screen.
  await turnView(page, 120, 0);
  const turned = await viewCamera(page);
  expect(Math.abs(turned.direction[2])).toBeLessThan(1e-6);
  expectNear(turned.up, [0, 0, 1]);
});
