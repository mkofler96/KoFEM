// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-621: an opened example shows the sizes its mesh was made with, so
// pressing Regenerate without changing anything gives about the same mesh. A
// file that does not record its sizes says so instead of passing the sizes the
// geometry suggests off as the mesh's own.

import { readFileSync } from "node:fs";
import { test, expect, type Page } from "./coverage";
import { gotoExample } from "./fixtures/app";
import { openTree } from "./fixtures/tree";
import { editMeta } from "./support/analysis-meta.mjs";

const ID = "cantilever-beam";
// examples/validation/cases/cantilever-beam.mjs: meshed at 25 mm, min 2.5 mm.
const MAX = "25";
const MIN = "2.5";

function meshState(page: Page) {
  return page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            elements: unknown[];
            stepBytes: Uint8Array | null;
          };
        };
      }
    ).__kofemStore.getState();
    return {
      elements: st.elements.length,
      stepBytes: st.stepBytes?.length ?? 0,
    };
  });
}

test("an opened example shows its mesh sizes, and re-meshing it unchanged gives the same mesh @pipeline", async ({
  page,
}) => {
  await gotoExample(page, ID);
  await expect
    .poll(async () => (await meshState(page)).stepBytes)
    .toBeGreaterThan(0);
  const opened = (await meshState(page)).elements;

  await openTree(page, "mesh");
  await expect(page.getByTestId("max-element-size")).toHaveValue(MAX);
  await expect(page.getByTestId("min-element-size")).toHaveValue(MIN);
  await expect(page.getByTestId("mesh-sizes-unknown")).toHaveCount(0);
  await expect(page.getByTestId("mesh-sizes-changed")).toHaveCount(0);

  // The same element count is a valid outcome, so wait on the mesh being
  // replaced, not on its count changing.
  await page.evaluate(() => {
    const win = window as unknown as {
      __kofemStore: { getState(): { elements: unknown[] } };
      __openedElements: unknown[];
    };
    win.__openedElements = win.__kofemStore.getState().elements;
  });
  await page.getByTestId("mesh-generate").click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const win = window as unknown as {
          __kofemStore: {
            getState(): { elements: unknown[]; isMeshing: boolean };
          };
          __openedElements: unknown[];
        };
        const st = win.__kofemStore.getState();
        return !st.isMeshing && st.elements !== win.__openedElements;
      }),
    )
    .toBe(true);
  await expect(page.getByTestId("meshing-error")).toHaveCount(0);
  const remeshed = (await meshState(page)).elements;
  expect(
    Math.abs(remeshed - opened) / opened,
    `${opened} elements opened, ${remeshed} after re-meshing unchanged`,
  ).toBeLessThan(0.05);
});

test("a mesh whose file does not record its sizes says the sizes shown are not its own", async ({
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
  await expect(page.getByTestId("mesh-sizes-unknown")).toBeVisible();
  await expect(page.getByTestId("max-element-size")).not.toHaveValue(MAX);
});
