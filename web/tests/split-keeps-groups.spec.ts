// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A split keeps the supports and loads on the faces it does not change
// (KOF-628). fin_two_parts.step: the base block (body 1, z = 0…30) is cut at
// z = 15. Its top face, which is clamped, and the fin's face, which is
// loaded, are not touched by the cut: both stay, and the model solves after
// the next mesh without picking anything again.

import path from "node:path";
import { test, expect } from "./coverage";
import { importStep } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { geometryCounts } from "./fixtures/split";
import {
  mesh,
  solve,
  solved,
  supportAndLoad,
  type Store,
} from "./fixtures/bodyModel";

const FIN_TWO_PARTS = path.resolve("..", "test_files", "fin_two_parts.step");

const groupFaces = (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const state = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    const faces = (groups: { name: string; faces: unknown[] }[]) =>
      groups.map((group) => ({
        name: group.name,
        faces: group.faces.length,
      }));
    return { supports: faces(state.bcGroups), loads: faces(state.loadGroups) };
  });

test("a split keeps the support and load on faces the cut does not change @pipeline", async ({
  page,
}) => {
  await importStep(page, FIN_TWO_PARTS);
  await mesh(page);
  await supportAndLoad(page, 2);
  const before = await groupFaces(page);

  await openTree(page, "split");
  await page.getByTestId("split-open").click();
  // The panel says only what the cut changes is cleared.
  await expect(page.getByText(/on the faces the cut changes/)).toBeVisible();
  const edits = (await geometryCounts(page)).edits;
  await page.getByTestId("split-mode-bodies").click();
  await page.getByTestId("split-axis").selectOption("z");
  await page.getByTestId("split-position").fill("15");
  await page.getByTestId("split-apply").click();
  await expect
    .poll(async () => (await geometryCounts(page)).edits)
    .toBe(edits + 1);

  expect(await groupFaces(page)).toEqual(before);
  await mesh(page);
  await solve(page);
  const result = await solved(page);
  expect(result.supports).toEqual(before.supports.map((g) => g.name));
  expect(result.loads).toEqual(before.loads.map((g) => g.name));
  expect(result.maxDisplacement).toBeGreaterThan(0);
});
