// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Studies and Results are built with "+ Add" like every other group: a static
// study is added and run, the run lands on a plot of its result, and further
// plots pick another field of the same result.

import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";

type Store = {
  getState(): {
    resultType: string;
    activeResult: string;
    resultPlots: { id: number; source: string; field: string | null }[];
  };
};
const state = (page: import("@playwright/test").Page) =>
  page.evaluate(() => {
    const st = (
      window as unknown as { __kofemStore: Store }
    ).__kofemStore.getState();
    return {
      resultType: st.resultType,
      activeResult: st.activeResult,
      plots: st.resultPlots,
    };
  });

test("a static study runs and its result is plotted, field by field", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  const title = page.getByTestId("panel-title");

  // Nothing to plot before a run.
  await page.getByTestId("tree-add-results").click();
  await expect(page.getByTestId("add-plot-von-mises-stress")).toBeDisabled();
  await expect(page.getByTestId("add-reactions")).toBeDisabled();
  await expect(page.getByText("Run a static study first")).toHaveCount(1);

  await page.getByTestId("tree-add-studies").click();
  await page.getByTestId("add-study-static").click();
  await expect(title).toHaveText("Static 1");
  await expect(page.getByTestId("check-fail")).toHaveCount(0);
  await page.getByRole("button", { name: /Run static solve/ }).click();

  // The run lands on a plot of its displacement.
  await expect(title).toHaveText("Displacement (magnitude)");
  expect((await state(page)).plots).toEqual([
    {
      id: 1,
      source: "static",
      field: "Displacement (magnitude)",
      section: null,
      name: null,
      view: {
        legendRanges: {},
        averaging: { method: "element", threshold: 1, acrossBodies: true },
        deformScale: { mode: "auto" },
        probes: [],
      },
    },
  ]);

  // + Add → Von Mises stress: a second plot, shown as soon as it is made.
  // The fields are listed by kind, a row each: its name, then its symbol.
  await page.getByTestId("tree-add-results").click();
  const group = (name: string) => page.getByRole("group", { name });
  await expect(group("Displacement").getByTestId("add-plot-uy")).toContainText(
    "In y",
  );
  await expect(
    group("Displacement").getByTestId("add-plot-uy").locator("math"),
  ).toHaveText("uy");
  await expect(
    group("Stress").getByTestId("add-plot-von-mises-stress"),
  ).toContainText("Von Mises");
  await expect(group("Other").getByTestId("add-reactions")).toBeEnabled();
  await expect(page.getByText("Run a static study first")).toHaveCount(0);
  // A stress tensor's components wait behind their own row.
  const sigmaXx = page.getByTestId("add-plot-normal-stress-sigmaxx");
  await expect(sigmaXx).toHaveCount(0);
  await page.getByTestId("add-stress-components").click();
  await expect(
    group("Stress").getByTestId("add-plot-normal-stress-sigmaxx"),
  ).toBeVisible();
  await page.getByTestId("add-plot-von-mises-stress").click();
  await expect(title).toHaveText("Von Mises stress");
  expect((await state(page)).resultType).toBe("Von Mises stress");

  // Picking the first plot again puts its field back on the viewport.
  await page.getByTestId("tree-plot-1").click();
  expect((await state(page)).resultType).toBe("Displacement (magnitude)");

  // A plot's field can be changed in place; deleting it leaves the other.
  await page.getByTestId("plot-field").selectOption("Uy");
  await expect(page.getByTestId("tree-plot-1")).toHaveText("uy");
  expect((await state(page)).resultType).toBe("Uy");
  await page.getByTestId("delete-plot").click();
  await expect(page.locator('[data-testid^="tree-plot-"]')).toHaveCount(1);
});
