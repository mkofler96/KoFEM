// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The temperature form and an interface explain themselves on hover, not in
// grey text under their fields (KOF-633): the formula syntax and what Bonded
// means are one ⓘ away, and a body's panel no longer repeats the bonding.

import path from "path";
import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { importStep } from "./fixtures/app";
import { addBoundary, openBody } from "./fixtures/tree";

const TWO_BOXES = path.resolve("..", "test_files", "two_boxes.stp");

test("the temperature formula's syntax is on hover, not under the field", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await addBoundary(page, "temperature");
  const form = page.getByTestId("temperature-section");
  await expect(page.getByTestId("temperature-formula")).toBeVisible();
  await expect(form.getByText(/stress-free/)).toHaveCount(0);
  const hint = form.getByRole("img", { name: /stress-free/ });
  await expect(hint).toHaveAttribute("title", /sqrt, abs, exp/);
});

test("an interface says what Bonded means on hover, and a body does not repeat it @pipeline", async ({
  page,
}) => {
  await importStep(page, TWO_BOXES);
  await page.getByTestId("tree-interface-1").click();
  await expect(page.getByTestId("interface-type-1")).toHaveValue("bonded");
  await expect(page.getByText(/share mesh nodes/)).toHaveCount(0);
  await expect(
    page.getByRole("img", { name: /share mesh nodes/ }),
  ).toHaveAttribute("title", /welded, glued and bolted/);

  await openBody(page, 1);
  await expect(page.getByTestId("body-material-1")).toBeVisible();
  await expect(page.getByText(/Touching bodies are bonded/)).toHaveCount(0);
});
