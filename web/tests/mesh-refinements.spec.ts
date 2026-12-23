// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-517: mesh refinements are added, edited and deleted like loads. "+ Add
// refinement" opens a panel of its own: pick faces or a body in the view,
// give a size, Save, and the Mesh panel is back. Each refinement is an entry
// under Mesh in the model tree that opens it for editing. The Mesh panel
// counts them from the start, before there is a mesh.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import path from "path";
import { importStep } from "./fixtures/app";
import { importStepText } from "./fixtures/split";
import { openBody, openTree } from "./fixtures/tree";
import { clickModelAt, lookFrom } from "./fixtures/viewport";
import { quarterStripWithHoleStep } from "../../examples/gallery/step-prism.mjs";

const HOLE_RADIUS = 10;
const THICKNESS = 5;
const STRIP = quarterStripWithHoleStep(
  HOLE_RADIUS,
  50,
  150,
  THICKNESS,
  "Quarter strip with a hole",
);
const ON_HOLE: [number, number, number] = [
  HOLE_RADIUS * Math.SQRT1_2,
  HOLE_RADIUS * Math.SQRT1_2,
  THICKNESS / 2,
];
const INTO_HOLE: [number, number, number] = [-1, -1, 0.8];
const TWO_BOXES = path.resolve("..", "test_files", "two_boxes.stp");
// two_boxes.stp: two 20 × 10 × 10 mm boxes side by side along x, body 1 from
// x = 0 to 20 and body 2 from 20 to 40; these are the centres of their tops.
const ON_BOX_1: [number, number, number] = [10, 5, 10];
const ON_BOX_2: [number, number, number] = [30, 5, 10];

interface Sizes {
  faceSizes: { faceIds: number[]; size: string }[];
  bodySizes: Record<number, string>;
}

function readSizes(page: Page): Promise<Sizes> {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            faceSizes: { faceIds: number[]; size: string }[];
            properties: { id: number; maxElementSize?: string }[];
          };
        };
      }
    ).__kofemStore.getState();
    const bodySizes: Record<number, string> = {};
    for (const p of state.properties)
      if (p.maxElementSize !== undefined) bodySizes[p.id] = p.maxElementSize;
    return { faceSizes: state.faceSizes, bodySizes };
  });
}

test("a face refinement is added, edited from the tree and deleted, like a load (KOF-517) @pipeline", async ({
  page,
}) => {
  await importStepText(page, STRIP);
  await openTree(page, "add-mesh");
  const title = page.getByTestId("panel-title");
  await expect(title).toHaveText("New mesh");
  await expect(page.getByTestId("mesh-refinement-count")).toHaveText("0");

  // + Add refinement opens a panel of its own, picking faces.
  await page.getByTestId("mesh-refinement-add").click();
  await expect(title).toHaveText("New refinement");
  await expect(page.getByTestId("refinement-save")).toBeDisabled();
  await lookFrom(page, INTO_HOLE);
  await clickModelAt(page, ON_HOLE);
  const picked = page.locator('[data-testid^="face-size-pick-"]');
  await expect(picked).toHaveCount(1);
  const hole = Number(
    (await picked.getAttribute("data-testid"))?.replace("face-size-pick-", ""),
  );
  await page.getByTestId("refinement-size").fill("0.5");
  await page.getByTestId("refinement-save").click();

  // Save is back on the Mesh panel, which lists and counts it.
  await expect(title).toHaveText("New mesh");
  await expect(page.getByTestId("mesh-refinement-count")).toHaveText("1");
  const row = page.getByTestId(`mesh-refinement-face-${hole}`);
  await expect(row).toContainText("1 face");
  await expect(row).toContainText("0.5 mm");
  expect((await readSizes(page)).faceSizes).toEqual([
    { faceIds: [hole], size: "0.5" },
  ]);

  // Its tree entry opens it for editing.
  await page.getByTestId(`tree-faceRefinement-${hole}`).click();
  await expect(page.getByTestId("refinement-size")).toHaveValue("0.5");
  await expect(page.getByTestId(`face-size-pick-${hole}`)).toBeVisible();
  await page.getByTestId("refinement-size").fill("0.8");
  await page.getByTestId("refinement-save").click();
  await expect(title).toHaveText("New mesh");
  await expect(row).toContainText("0.8 mm");

  // Cancel leaves it as it was.
  await row.click();
  await page.getByTestId("refinement-size").fill("3");
  await page.getByTestId("refinement-cancel").click();
  await expect(title).toHaveText("New mesh");
  await expect(row).toContainText("0.8 mm");

  // Deleting it empties the list and the tree.
  await row.click();
  await page.getByTestId("refinement-delete").click();
  await expect(title).toHaveText("New mesh");
  await expect(page.getByTestId("mesh-refinement-count")).toHaveText("0");
  await expect(page.getByTestId(`tree-faceRefinement-${hole}`)).toHaveCount(0);
  expect((await readSizes(page)).faceSizes).toEqual([]);
});

test("a body refinement replaces the body's own size field (KOF-517) @pipeline", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await openTree(page, "add-mesh");
  await page.getByTestId("max-element-size").fill("5");
  await page.getByTestId("min-element-size").fill("0.5");

  // The body's own entry no longer has a size.
  await openBody(page, 2);
  await expect(page.getByTestId("region-max-size-2")).toHaveCount(0);

  // A body refinement, from the tree's + Add refinement.
  await page.getByTestId("tree-add-refinement").click();
  await expect(page.getByTestId("panel-title")).toHaveText("New refinement");
  await page.getByTestId("refinement-kind-body").click();
  await page.getByTestId("refinement-size").fill("4");

  // The body is picked with the mouse in the view, not from a list (KOF-560):
  // nothing is picked until a body is clicked, and a click on another body
  // replaces it.
  await expect(page.getByTestId("refinement-body")).toHaveCount(0);
  await expect(page.getByTestId("refinement-save")).toBeDisabled();
  await clickModelAt(page, ON_BOX_1);
  await expect(page.getByTestId("refinement-body-pick-1")).toContainText(
    "Body 1",
  );
  await clickModelAt(page, ON_BOX_2);
  await expect(page.getByTestId("refinement-body-pick-1")).toHaveCount(0);
  await expect(page.getByTestId("refinement-body-pick-2")).toContainText(
    "Body 2",
  );
  await page.getByTestId("refinement-save").click();
  await expect(page.getByTestId("panel-title")).toHaveText("New mesh");
  await expect(page.getByTestId("mesh-refinement-count")).toHaveText("1");
  await expect(page.getByTestId("mesh-refinement-body-2")).toContainText(
    "Body 2",
  );
  await expect(page.getByTestId("mesh-refinement-body-2")).toContainText(
    "4 mm",
  );
  expect((await readSizes(page)).bodySizes).toEqual({ 2: "4" });

  // It meshes, and stays listed under the mesh.
  await page.getByTestId("mesh-generate").click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();
  await expect(page.getByTestId("tree-bodyRefinement-2")).toBeVisible();

  // Deleting it clears the body's size; the mesh is then out of date.
  await page.getByTestId("tree-bodyRefinement-2").click();
  await expect(page.getByTestId("refinement-size")).toHaveValue("4");
  await expect(page.getByTestId("refinement-body-pick-2")).toContainText(
    "Body 2",
  );
  await page.getByTestId("refinement-delete").click();
  await expect(page.getByTestId("panel-title")).toHaveText("Volume mesh");
  await expect(page.getByTestId("mesh-refinement-count")).toHaveText("0");
  await expect(page.getByTestId("mesh-sizes-changed")).toBeVisible();
  expect((await readSizes(page)).bodySizes).toEqual({});
});
