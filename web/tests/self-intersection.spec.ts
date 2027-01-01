// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A part whose own faces run through each other (KOF-669): the Mesh panel says
// that no element size helps and sends the part back to CAD. A sound part whose
// mesh is too coarse for a thin wall is sent to a smaller element size instead.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { fixturePath, importStep } from "./fixtures/app";

async function meshAt(page: Page, size: string): Promise<void> {
  await page.getByTestId("max-element-size").fill(size);
  await page.getByTestId("mesh-generate").click();
}

const selfIntersection = (page: Page) =>
  page.getByTestId("self-intersection-warning");
const coarse = (page: Page) => page.getByTestId("surface-overlap-warning");

test("a part that runs into itself is sent back to CAD @pipeline", async ({
  page,
}) => {
  await importStep(page, fixturePath("self_intersecting_pocket.step"));
  await meshAt(page, "5");
  await expect(selfIntersection(page)).toContainText(
    "run through each other in 1 place",
  );
  await expect(selfIntersection(page)).toContainText("No element size");
  await expect(selfIntersection(page)).toContainText("in CAD");
  await expect(coarse(page)).toHaveCount(0);
});

test("a body that runs into itself stops the mesh of the whole part @pipeline", async ({
  page,
}) => {
  await importStep(page, fixturePath("self_intersecting_beside_solid.step"));
  await meshAt(page, "5");
  await expect(selfIntersection(page)).toBeVisible();
  await expect(page.getByTestId("mesh-generate")).not.toContainText(
    "Regenerate",
  );
});

test("a mesh too coarse for a thin wall is sent to a smaller size, which works @pipeline", async ({
  page,
}) => {
  await importStep(page, fixturePath("eccentric_tube.step"));
  await meshAt(page, "12");
  await expect(coarse(page)).toContainText("Use smaller elements");
  await expect(selfIntersection(page)).toHaveCount(0);

  await meshAt(page, "2");
  await expect(page.getByTestId("mesh-generate")).toContainText("Regenerate");
  await expect(coarse(page)).toHaveCount(0);
});
