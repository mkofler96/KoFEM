// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The optimization's settings explain themselves on hover, not in grey text
// under every field (KOF-622): what the penalty exponent is, what the volume
// fraction means, what SIMP and the level set do.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";

async function openOptimization(page: Page): Promise<void> {
  await gotoExample(page, "mbb-beam-topopt");
  const id = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: {
            getState(): { studies: { id: number; kind: string }[] };
          };
        }
      ).__kofemStore
        .getState()
        .studies.find((s) => s.kind === "topopt")?.id,
  );
  if (id === undefined) throw new Error("the MBB example has no optimization");
  await page.getByTestId(`tree-study-${id}`).click();
}

test("the optimization's hints are on hover, not under the fields", async ({
  page,
}) => {
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  await expect(panel).toBeVisible();
  // No explanation is spelled out under a field or the method toggle.
  await expect(panel.getByText(/fraction of material to keep/i)).toHaveCount(0);
  await expect(panel.getByText(/Density per element/)).toHaveCount(0);
  // Each is one hover away, on a symbol named by it.
  const hint = panel.getByRole("img", {
    name: /fraction of material to keep/i,
  });
  await expect(hint).toHaveAttribute("title", /fraction of material to keep/i);
  await expect(panel.getByRole("button", { name: "SIMP" })).toHaveAttribute(
    "title",
    /Density per element/,
  );
});

test("a ready static case is one pre-flight row", async ({ page }) => {
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  await expect(panel.getByTestId("check-ok")).toHaveCount(1);
  await expect(panel.getByTestId("check-ok")).toContainText("Static case");
  await expect(panel.getByText(/Mesh ready/)).toHaveCount(0);
});

// KOF-644: keeping the elements at loads and supports solid is one checkbox,
// its reason one hover away. The example was made with it, as a new
// optimization is.
test("keeping loads and supports solid is a checkbox explained on hover", async ({
  page,
}) => {
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  const keep = panel.getByTestId("topopt-keep-loads-and-supports");
  await expect(keep).toBeChecked();
  await expect(panel.getByText(/so the design stays attached/)).toHaveCount(0);
  await expect(
    panel.getByRole("img", { name: /so the design stays attached/ }),
  ).toHaveAttribute("title", /where loads and supports act/);
  await panel.getByText("Keep loads and supports solid").click();
  await expect(keep).not.toBeChecked();
});

// KOF-249: the Heaviside projection is one SIMP checkbox, its reason one
// hover away. The level-set method draws a sharp boundary without it, so it
// is not offered there.
test("a crisp design is a SIMP checkbox explained on hover", async ({
  page,
}) => {
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  const crisp = panel.getByTestId("topopt-projection");
  await expect(crisp).toBeChecked();
  await expect(panel.getByText(/no gray elements/)).toHaveCount(0);
  await expect(
    panel.getByRole("img", { name: /no gray elements/ }),
  ).toHaveAttribute("title", /more iterations/);
  await panel.getByText("Crisp design").click();
  await expect(crisp).not.toBeChecked();
  await panel.getByRole("button", { name: "Level set" }).click();
  await expect(crisp).toHaveCount(0);
});
