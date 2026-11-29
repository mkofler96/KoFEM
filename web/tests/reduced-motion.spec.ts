// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Locator, Page, Route } from "@playwright/test";
import { fileURLToPath } from "url";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";

// Users who ask their system for reduced motion see no pulsing in the solver
// (KOF-513): the status bar's engine bar and the log's busy dot hold still at
// full strength, so they still read as active, and nothing else in the app
// transitions. Everyone else keeps the motion.

const STEP_FILE = fileURLToPath(
  new URL("./fixtures/tube.stp", import.meta.url),
);

const animationName = (el: Locator) =>
  el.evaluate((node) => getComputedStyle(node).animationName);
const opacity = (el: Locator) =>
  el.evaluate((node) => getComputedStyle(node).opacity);

// Every element on the page that would still move, with its transition and
// animation.
const movingElements = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("*")].flatMap((node) => {
      const style = getComputedStyle(node);
      const longest = Math.max(
        ...style.transitionDuration.split(",").map((d) => parseFloat(d)),
      );
      return longest > 0 || style.animationName !== "none"
        ? [`${node.className}: ${style.transition}; ${style.animation}`]
        : [];
    }),
  );

test.describe("with reduced motion", () => {
  // Playwright Test passes reducedMotion to the browser only in contextOptions.
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("the engine and log pulses hold still @pipeline", async ({
    page,
    context,
  }) => {
    // A mesh restarts the engine; the restart's download is held until the
    // end, so the next mesh waits with both pulses on screen.
    let hold = false;
    const held: Route[] = [];
    await context.route(/kofem_wasm_emcc[^/]*\.wasm$/, (route) =>
      hold ? held.push(route) : route.continue(),
    );

    await gotoApp(page);
    await startEmptyAnalysis(page);
    await page
      .locator('input[type="file"][accept=".stp,.step"]')
      .setInputFiles(STEP_FILE);
    const meshButton = page.getByTestId("mesh-generate");
    await expect(meshButton).toHaveText(/Generate mesh/);
    hold = true;
    await meshButton.click();
    await expect(meshButton).toHaveText(/Regenerate mesh/);
    await expect.poll(() => held.length).toBeGreaterThan(0);

    await meshButton.click();
    const logDot = page.getByTestId("log-busy");
    const engineFill = page.getByTestId("engine-fill");
    await expect(logDot).toBeVisible();
    await expect(engineFill).toBeVisible();

    expect.soft(await animationName(engineFill)).toBe("none");
    expect.soft(await opacity(engineFill)).toBe("1");
    expect.soft(await animationName(logDot)).toBe("none");
    expect.soft(await opacity(logDot)).toBe("1");

    hold = false;
    for (const route of held) await route.continue();
    await expect(logDot).toBeHidden();
  });

  test("nothing on the start screen transitions or animates", async ({
    page,
  }) => {
    await gotoApp(page);
    await expect(page.getByTestId("start-tile-new")).toBeVisible();
    expect(await movingElements(page)).toEqual([]);
  });
});

test.describe("without reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  test("the start screen keeps its transitions", async ({ page }) => {
    await gotoApp(page);
    await expect(page.getByTestId("start-tile-new")).toBeVisible();
    expect(await movingElements(page)).not.toEqual([]);
  });
});
