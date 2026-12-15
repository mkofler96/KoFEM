// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { fixturePath, gotoApp } from "./fixtures/app";

// The solver opens on a start screen (KOF-529): the tutorial and the examples
// from the generated start-panel list (examples/validation/lib/start-panel.mjs),
// one section each, beside the Start Your Own panel (KOF-538,
// start-panel.spec.ts).

function startScreen(page: Page) {
  return page.getByTestId("start-screen");
}

function startPanel(page: Page) {
  return page.getByRole("complementary", { name: "Start Your Own" });
}

function section(page: Page, name: string) {
  return startScreen(page).getByRole("region", { name });
}

function nodeCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { nodes: unknown[] } };
        }
      ).__kofemStore.getState().nodes.length,
  );
}

test("the solver opens on the start screen, without the tree or the import panel", async ({
  page,
}) => {
  await gotoApp(page);
  await expect(startScreen(page).getByRole("heading")).toHaveText([
    "Tutorials",
    "Showcases",
    "Validation",
    "NAFEMS",
  ]);
  await expect(startPanel(page).getByRole("button")).toHaveText([
    "New Empty Analysis",
    /From STEP/,
    /From IGES/,
    /Open KoFEM File/,
    /From STL/,
  ]);
  const stl = startPanel(page).getByRole("button", {
    name: /From STL/,
  });
  await expect(stl).toBeDisabled();
  await expect(stl).toContainText("Coming soon");
  await expect(
    section(page, "Tutorials").getByRole("button", {
      name: "Tutorial",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Model tree" }),
  ).toHaveCount(0);
  await expect(page.getByTestId("panel-title")).toHaveCount(0);
  // The status bar keeps only the version and the disclaimer link.
  const bar = page.getByTestId("status-bar");
  await expect(bar.getByTestId("app-version")).toBeVisible();
  await expect(bar.getByRole("link", { name: "No warranty" })).toBeVisible();
  await expect(bar.getByRole("toolbar")).toHaveCount(0);
  await expect(bar.getByTestId("engine-status")).toHaveCount(0);
  await expect(bar).not.toContainText("MPa");
});

test("the example sections come from the generated start-panel list", async ({
  page,
}) => {
  await gotoApp(page);
  await expect(
    section(page, "Showcases").getByRole("button", {
      name: "MBB Beam, Topology Optimization",
    }),
  ).toBeVisible();
  await expect(
    section(page, "NAFEMS").getByRole("button", {
      name: "LE1: Elliptic Membrane",
    }),
  ).toBeVisible();
  await expect(
    section(page, "NAFEMS").getByRole("link", {
      name: "All NAFEMS benchmarks",
    }),
  ).toHaveAttribute("href", "/examples/#nafems");
});

test("a start-panel list that fails to load is reported", async ({ page }) => {
  await page.route("**/examples/start-panel.json", (route) =>
    route.fulfill({ status: 404, body: "Not Found" }),
  );
  await gotoApp(page);
  await expect(startScreen(page).getByRole("alert")).toContainText(
    "The examples could not be loaded",
  );
  await expect(
    startPanel(page).getByRole("button", { name: "New Empty Analysis" }),
  ).toBeEnabled();
});

test("New Empty Analysis opens the import panel and the tree", async ({
  page,
}) => {
  await gotoApp(page);
  await startPanel(page)
    .getByRole("button", { name: "New Empty Analysis" })
    .click();
  await expect(startScreen(page)).toBeHidden();
  await expect(page.getByTestId("panel-title")).toHaveText("Add geometry");
  await expect(
    page.getByRole("navigation", { name: "Model tree" }),
  ).toBeVisible();
  await expect(
    page.getByTestId("status-bar").getByRole("toolbar"),
  ).toBeVisible();
});

test("From STEP imports the picked file @pipeline", async ({ page }) => {
  await gotoApp(page);
  const chooser = page.waitForEvent("filechooser");
  await startPanel(page)
    .getByRole("button", { name: /From STEP/ })
    .click();
  await (await chooser).setFiles(fixturePath("tube.stp"));
  await expect(
    page.getByRole("button").filter({ hasText: "Generate mesh" }),
  ).toBeVisible();
  await expect(startScreen(page)).toBeHidden();
});

test("Open KoFEM File picks a saved analysis", async ({ page }) => {
  await gotoApp(page);
  const chooser = page.waitForEvent("filechooser");
  await startPanel(page)
    .getByRole("button", { name: /Open KoFEM File/ })
    .click();
  expect(await (await chooser).element().getAttribute("accept")).toBe(
    ".vtu,.zip",
  );
});

test("an example tile opens that example", async ({ page }) => {
  await gotoApp(page);
  await section(page, "Validation")
    .getByRole("button", { name: "Axial Bar in Tension" })
    .click();
  await expect.poll(() => nodeCount(page)).toBeGreaterThan(0);
  await expect(startScreen(page)).toBeHidden();
});

// The tile and the guide it starts carry one name (KOF-633); before, the tile
// said "Interactive Tutorial" and the guide "SAMPLE".
test("the Tutorial tile starts the guided tutorial", async ({ page }) => {
  await gotoApp(page);
  await startScreen(page)
    .getByRole("button", { name: "Tutorial", exact: true })
    .click();
  await expect(startScreen(page)).toBeHidden();
  const guide = page.getByRole("region", { name: "Tutorial", exact: true });
  await expect(guide).toBeVisible();
  await expect(guide).toHaveAttribute("data-testid", "sample-guide");
  await expect(guide.getByText("Tutorial", { exact: true })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("New Empty Analysis opens the import panel", async ({ page }) => {
    await gotoApp(page);
    await page.getByRole("button", { name: "Show panel" }).click();
    await startPanel(page)
      .getByRole("button", { name: "New Empty Analysis" })
      .click();
    await expect(
      page.getByRole("button", { name: "Import STEP" }),
    ).toBeVisible();
  });
});
