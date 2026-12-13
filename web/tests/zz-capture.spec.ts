import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoExample } from "./fixtures/app";

const DIR = process.env.SHOT_DIR as string;

async function shoot(page: Page, name: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: `${DIR}/${name}-desktop.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: `${DIR}/${name}-phone.png` });
}

test.use({ viewport: { width: 1440, height: 900 } });

test("capture material @pipeline", async ({ page }) => {
  await gotoExample(page, "cantilever-beam");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
  console.log("solved", await page.getByTestId("probe-value-max").getAttribute("data-value"));
  await page.getByTestId("tree-material-1").click();
  await page.locator("div", { has: page.getByText("E (MPa)", { exact: true }) }).last().locator("input").fill("70000");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByTestId("tree-plot-1").click();
  console.log("after edit", await page.getByTestId("probe-value-max").count());
  await shoot(page, "material");
});

test("capture load @pipeline", async ({ page }) => {
  await gotoExample(page, "mbb-beam-topopt");
  const run = page.getByRole("button", { name: /Run optimization/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByText("Run summary")).toBeVisible();
  await page.locator('[data-testid^="tree-load-"]').first().click();
  const form = page.getByTestId("load-edit-form");
  await form.locator("input").nth(1).fill("-5000");
  await form.getByRole("button", { name: "Save" }).click();
  await page.locator('[data-testid^="tree-plot-"]').first().click();
  await shoot(page, "load");
});
