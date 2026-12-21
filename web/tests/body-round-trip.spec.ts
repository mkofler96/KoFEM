// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Changing a body and changing it back gives back the model it was (KOF-628):
// a body switched Solid → Shell → Solid solves as if it had never been
// switched, and a body suppressed and un-suppressed comes back with its
// supports and loads.
//
// fin_two_parts.step: a 50 × 100 × 30 mm base block (body 1) with a 2 mm fin
// (body 2). The block's top is clamped and a load pushes on a face, both
// picked as whole CAD faces, so each re-mesh carries them over.

import path from "node:path";
import { test, expect } from "./coverage";
import { importStep } from "./fixtures/app";
import { openBody, openTree, setElementType } from "./fixtures/tree";
import {
  mesh,
  solve,
  solved,
  supportAndLoad,
  type Store,
} from "./fixtures/bodyModel";

const FIN_TWO_PARTS = path.resolve("..", "test_files", "fin_two_parts.step");

test("a body switched Solid → Shell → Solid solves as if never switched @pipeline", async ({
  page,
}) => {
  await importStep(page, FIN_TWO_PARTS);
  await mesh(page);
  await supportAndLoad(page, 1);
  await solve(page);
  const never = await solved(page);
  expect(never.elementTypes).toEqual(["CTETRA"]);

  await setElementType(page, 2, "shell");
  await mesh(page);
  await solve(page);
  expect((await solved(page)).elementTypes).toEqual(["CTETRA", "CTRIA3"]);
  // Two bodies of one material, whatever the shell sections (KOF-628), and a
  // status bar that lists the shells with the tetrahedra.
  await openTree(page, "static");
  await expect(
    page.getByText("Materials assigned · 2 bodies · 1 material"),
  ).toBeVisible();
  await expect(page.getByText("Loads applied · 1 face load")).toBeVisible();
  await page.getByTestId("tree-mesh-1").click();
  await expect(page.getByTestId("status-bar")).toContainText("shell triangles");
  await expect(page.getByTestId("status-bar")).toContainText("tetrahedra");

  await setElementType(page, 2, "solid");
  await mesh(page);
  // The 2 mm fin is too thin for linear tets: the note offers the remedies
  // the model takes, shells among them.
  await openTree(page, "static");
  await expect(page.getByText(/Thin wall on body 2/)).toBeVisible();
  await expect(page.getByText(/takes neither quadratic/)).toHaveCount(0);
  await solve(page);
  const back = await solved(page);
  expect(back.elementTypes).toEqual(never.elementTypes);
  expect(back.nodes).toBe(never.nodes);
  expect(back.properties).toEqual(never.properties);
  expect(back.supports).toEqual(never.supports);
  expect(back.loads).toEqual(never.loads);
  expect(back.maxDisplacement).toBeCloseTo(never.maxDisplacement, 9);
});

test("a body suppressed and un-suppressed comes back with its loads @pipeline", async ({
  page,
}) => {
  await importStep(page, FIN_TWO_PARTS);
  await mesh(page);
  // The load is on the fin, the body that is suppressed.
  await supportAndLoad(page, 2);
  await solve(page);
  const before = await solved(page);

  await openBody(page, 2);
  await page.getByTestId("body-suppressed-2").check();
  await mesh(page);
  // The load is suppressed with its body: listed as such, with no notice.
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __kofemStore: Store }).__kofemStore.getState()
          .remeshNotice,
    ),
  ).toBeNull();
  await expect(page.locator('[data-testid^="tree-load-"]')).toContainText(
    "suppressed",
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as { __kofemStore: Store }).__kofemStore
        .getState()
        .loadGroups.map((g) => g.name),
    ),
  ).toEqual(before.loads);

  await openBody(page, 2);
  await page.getByTestId("body-suppressed-2").uncheck();
  await mesh(page);
  await solve(page);
  const after = await solved(page);
  expect(after.nodes).toBe(before.nodes);
  expect(after.properties).toEqual(before.properties);
  expect(after.supports).toEqual(before.supports);
  expect(after.loads).toEqual(before.loads);
  expect(after.maxDisplacement).toBeCloseTo(before.maxDisplacement, 9);
});
