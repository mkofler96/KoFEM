// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: a picked face has one name everywhere. The QA test of 13 Dec found
// every pick listed as "Face 1" in the panel while the status bar called the
// same face "Face 2", so a support and a load on different faces read alike.
// A whole CAD face is now named by its CAD face, as the status bar names it.
// Driven on the hollow shaft example: face 1 is the outer cylinder, 4 the
// end z = 500 (face-properties.spec.ts).

import { test, expect } from "./coverage";
import { addBoundary } from "./fixtures/tree";
import { clickModelAt, lookFrom } from "./fixtures/viewport";

test("a picked face is named as the status bar names it, in the panel and on its group @pipeline", async ({
  page,
}) => {
  await page.goto("/app/?example=shaft-torsion");
  await expect(
    page.getByRole("button", { name: /Run static solve/ }),
  ).toBeEnabled();

  await addBoundary(page, "bc");
  await lookFrom(page, [0.3, 0.3, 1]);
  await clickModelAt(page, [0, 40, 500]);
  await expect(page.getByTestId("picked-face")).toHaveText(/^Face 4 · /);
  const panel = page.locator("body");
  await expect(panel.getByText(/^Face 4 \(\d+ nodes\)$/)).toBeVisible();
  await page.getByRole("button", { name: "Apply support" }).click();

  await addBoundary(page, "load");
  await lookFrom(page, [1, 0.3, 0.3]);
  await clickModelAt(page, [50, 0, 250]);
  await expect(page.getByTestId("picked-face")).toHaveText(/^Face 1 · /);
  await expect(panel.getByText(/^Face 1 \(\d+ nodes\)$/)).toBeVisible();

  // The new support's card names its face as the status bar did.
  const support = await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: {
          getState(): { bcGroups: { id: number; faces: unknown[] }[] };
        };
      }
    ).__kofemStore
      .getState()
      .bcGroups.at(-1),
  );
  expect(support?.faces).toHaveLength(1);
  await page.getByTestId(`tree-bc-${support?.id}`).click();
  await expect(panel.getByText("Face 4", { exact: true })).toBeVisible();
});
