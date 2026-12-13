// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-621: an opened example shows the sizes its mesh was made with, so
// Regenerate without a change gives the same mesh. A file that does not record
// its sizes marks the suggested ones as such.

import { readFileSync } from "node:fs";
import { test, expect } from "./coverage";
import { gotoExample, markMesh, meshState } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { editMeta } from "./support/analysis-meta.mjs";

const ID = "cantilever-beam";
// examples/validation/cases/cantilever-beam.mjs: meshed at 25 mm, min 2.5 mm.
const MAX = "25";
const MIN = "2.5";

test("an opened example shows its mesh sizes, and re-meshing it unchanged gives the same element count @pipeline", async ({
  page,
}) => {
  await gotoExample(page, ID);
  await expect
    .poll(async () => (await meshState(page)).geometryLoaded)
    .toBe(true);
  const opened = (await meshState(page)).elements;

  await openTree(page, "mesh");
  await expect(page.getByTestId("max-element-size")).toHaveValue(MAX);
  await expect(page.getByTestId("min-element-size")).toHaveValue(MIN);
  await expect(page.getByTestId("mesh-sizes-unknown")).toHaveCount(0);
  await expect(page.getByTestId("mesh-sizes-changed")).toHaveCount(0);

  await markMesh(page);
  await page.getByTestId("mesh-generate").click();
  await expect
    .poll(async () => {
      const st = await meshState(page);
      return !st.meshing && !st.marked;
    })
    .toBe(true);
  await expect(page.getByTestId("meshing-error")).toHaveCount(0);
  expect((await meshState(page)).elements).toBe(opened);
});

test("a mesh whose file does not record its sizes marks the sizes shown as suggested", async ({
  page,
}) => {
  const vtu = readFileSync(
    new URL(`../../examples/gallery/site/${ID}.vtu`, import.meta.url),
    "utf8",
  );
  await page.route(`**/examples/${ID}.vtu`, (route) =>
    route.fulfill({
      // The example as a file saved before the app recorded mesh sizes.
      body: editMeta(vtu, (meta: { meshSizes?: unknown }) => {
        delete meta.meshSizes;
      }),
      contentType: "application/xml",
    }),
  );
  await gotoExample(page, ID);
  await openTree(page, "mesh");
  await expect(
    page.getByRole("img", { name: "Suggested sizes" }),
  ).toBeVisible();
  await expect(page.getByTestId("max-element-size")).not.toHaveValue(MAX);
});
