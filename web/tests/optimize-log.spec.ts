// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-633.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

async function runOptimization(page: Page): Promise<void> {
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Density threshold")).toBeVisible();
  await openTree(page, "topopt");
}

test("Optimize panel: the run log starts folded, stays unfolded, and scrolls only itself @pipeline", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await openTree(page, "topopt");
  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("6");
  await runOptimization(page);

  const toggle = page.getByRole("button", { name: /^(Show|Hide) log$/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText(/\[topopt\] it 1:/)).toHaveCount(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText(/\[topopt\] it 1:/)).toBeVisible();

  // Every scroll of a box around the log, while lines stream into it. The
  // browser reports a scroll with its next frame, so the one that brought the
  // toggle into view for the click above can still be on its way: it reports
  // the position the box already has (KOF-672).
  await page.evaluate(() => {
    const recorder = window as Window & { __panelScrolls?: number[] };
    recorder.__panelScrolls = [];
    const position = new WeakMap<Element, number>();
    for (
      let box = document.querySelector('[data-testid="progress-log"]');
      box !== null;
      box = box.parentElement
    )
      position.set(box, box.scrollTop);
    document.addEventListener(
      "scroll",
      (e) => {
        const box = e.target;
        const log = document.querySelector('[data-testid="progress-log"]');
        if (
          box instanceof Element &&
          log !== null &&
          box !== log &&
          box.contains(log) &&
          // A box mounted since starts at the top.
          box.scrollTop !== (position.get(box) ?? 0)
        ) {
          position.set(box, box.scrollTop);
          recorder.__panelScrolls?.push(box.scrollTop);
        }
      },
      true,
    );
  });
  // Started without a click, which would scroll the panel to the button.
  await page.evaluate(() =>
    (
      window as Window & { __kofemTriggerOptimize?: () => void }
    ).__kofemTriggerOptimize?.(),
  );
  await expect(page.getByText("Density threshold")).toBeVisible();
  await openTree(page, "topopt");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const scrolls = await page.evaluate(
    () => (window as Window & { __panelScrolls?: number[] }).__panelScrolls,
  );
  expect(scrolls).toEqual([]);
});
