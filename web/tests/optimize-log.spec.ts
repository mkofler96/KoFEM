// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The optimization's log starts folded, like the mesh and solve logs (KOF-633):
// its raw "[topopt]" and solver lines change no decision, so the panel shows
// them only when the user unfolds "Logs".

import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

test("Optimize panel: the run log starts folded and unfolds on request @pipeline", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await openTree(page, "topopt");

  await page.getByLabel("Filter r_min").fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("4");
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Density threshold")).toBeVisible();

  await openTree(page, "topopt");
  const toggle = page.getByRole("button", { name: /^logs\b/i });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText(/\[topopt\] it 1:/)).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText(/\[topopt\] it 1:/)).toBeVisible();
});
