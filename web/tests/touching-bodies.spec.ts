// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-623: two boxes that touch only along an edge are not joined by the mesh.
// test_files/two_boxes_edge.stp is two_boxes.stp with the second box moved
// 10 mm along y; the engine's imprint shares the edge x = 20, y = 10, which
// would join the boxes at the nodes on it. Once meshed, each box has its own
// nodes there, so box 2, loaded and held by nothing, is named as free in every
// direction before the solve.

import type { Page } from "@playwright/test";
import path from "path";
import { test, expect } from "./coverage";
import { importStep } from "./fixtures/app";
import { openTree } from "./fixtures/tree";

const TWO_BOXES_EDGE = path.resolve("..", "test_files", "two_boxes_edge.stp");

interface StoreState {
  nodes: { id: number; x: number }[];
  elements: { propertyId: number; nodeIds: number[] }[];
  fitViewTrigger: number;
  createBcGroup(
    faces: { label: string; nodeIds: number[] }[],
    dofs: number[],
    values: number[],
  ): void;
  createLoadGroup(
    faces: { label: string; nodeIds: number[] }[],
    dof: number,
    totalForce: number,
  ): void;
}

const store = (page: Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: { getState(): StoreState } }
    ).__kofemStore.getState();
    const bodyNodes = (body: number) =>
      new Set(
        state.elements
          .filter((e) => e.propertyId === body)
          .flatMap((e) => e.nodeIds),
      );
    const one = bodyNodes(1);
    return {
      generation: state.fitViewTrigger,
      shared: [...bodyNodes(2)].filter((id) => one.has(id)).length,
    };
  });

// Box 1 clamped on its x = 0 face, box 2 pulled along y on its x = 40 face.
const supportAndLoad = (page: Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: { getState(): StoreState } }
    ).__kofemStore.getState();
    const at = (x: number) =>
      state.nodes.filter((n) => Math.abs(n.x - x) < 1e-9).map((n) => n.id);
    state.createBcGroup(
      [{ label: "Face 1", nodeIds: at(0) }],
      [0, 1, 2],
      [0, 0, 0],
    );
    state.createLoadGroup([{ label: "Face 2", nodeIds: at(40) }], 1, -1000);
  });

test("boxes touching along an edge are meshed apart, and the loose box is named before the solve @pipeline", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES_EDGE);
  const before = (await store(page)).generation;
  await openTree(page, "add-mesh");
  await page
    .getByRole("button")
    .filter({ hasText: /generate mesh/i })
    .click();
  await expect
    .poll(async () => (await store(page)).generation)
    .toBeGreaterThan(before);
  expect((await store(page)).shared).toBe(0);

  await supportAndLoad(page);
  await openTree(page, "static");
  await expect(
    page.getByTestId("check-fail").filter({
      hasText:
        "Body 2 can still move along X, Y and Z, and rotate about X, Y and Z.",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Run static solve/ }),
  ).toBeDisabled();
});
