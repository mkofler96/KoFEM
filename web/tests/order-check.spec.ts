// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Check convergence (KOF-492): one click in Results re-solves the result's
// mesh at element order 2 and shows how far the max displacement and the P99
// von Mises moved. On the cantilever beam, linear tetrahedra lock in bending
// (−15 % at 25 mm, examples/validation/cases/cantilever-beam.mjs), so the
// check flags the order-1 result; order 2 lands on beam theory. A shell model
// refuses order 2 in the solver's words.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";

type OrderStore = {
  getState(): { setElementOrder(order: number): void; elementOrder: number };
};

async function openExample(page: Page, id: string): Promise<void> {
  await page.goto(`/app/?example=${id}`);
  await expect(page.locator("nav")).toBeVisible();
}

function runButton(page: Page) {
  return page.getByRole("button", { name: /Run static solve/ });
}

async function solve(page: Page): Promise<void> {
  const run = runButton(page);
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

async function readNumber(page: Page, testId: string): Promise<number> {
  const value = page.getByTestId(testId);
  await expect(value).toHaveAttribute("data-value", /\d/);
  return Number(await value.getAttribute("data-value"));
}

test("the order-2 re-solve flags a locked linear cantilever @pipeline", async ({
  page,
}) => {
  await openExample(page, "cantilever-beam");
  // The example opens quadratic; it has loaded once it is ready to solve.
  await expect(runButton(page)).toBeEnabled();
  await page.evaluate(() =>
    (window as unknown as { __kofemStore: OrderStore }).__kofemStore
      .getState()
      .setElementOrder(1),
  );
  await solve(page);

  const run = page.getByTestId("order-check-run");
  await expect(run).toBeEnabled();
  await run.click();
  const verdict = page.getByTestId("order-check-verdict");
  await expect(verdict).toBeVisible();
  await expect(page.getByTestId("order-check-error")).toHaveCount(0);

  // Order 1 is the result on display: its max |U| is the plot's max.
  const linear = await readNumber(page, "order-check-displacement-1");
  const shownMax = await readNumber(page, "probe-value-max");
  expect(linear).toBeCloseTo(shownMax, 9);

  // δ = P·L³ / (3·E·I) = 1e4 · 1000³ / (3 · 210000 · 100⁴/12) ≈ 1.905 mm.
  const beamTheory = (1e4 * 1000 ** 3) / ((3 * 210000 * 100 ** 4) / 12);
  const quadratic = await readNumber(page, "order-check-displacement-2");
  expect(Math.abs(quadratic / beamTheory - 1)).toBeLessThan(0.03);
  expect(linear).toBeLessThan(quadratic);

  const change = await readNumber(page, "order-check-displacement-change");
  expect(change).toBeCloseTo((quadratic - linear) / linear, 9);
  expect(change).toBeGreaterThan(0.05);
  const stressChange = await readNumber(page, "order-check-stress-change");
  const p99Linear = await readNumber(page, "order-check-stress-1");
  const p99Quadratic = await readNumber(page, "order-check-stress-2");
  expect(stressChange).toBeCloseTo((p99Quadratic - p99Linear) / p99Linear, 9);

  await expect(verdict).toHaveAttribute("data-converged", "false");
  await expect(verdict).toHaveText(
    /^Not converged: max \|U\| changed by [\d.]+ %.* at order 2, more than 5 %\. Solve with quadratic elements\.$/,
  );
  // The check leaves the result and the Solve setting as they were.
  expect(
    await page.evaluate(
      () =>
        (
          window as unknown as { __kofemStore: OrderStore }
        ).__kofemStore.getState().elementOrder,
    ),
  ).toBe(1);
  expect(await readNumber(page, "probe-value-max")).toBe(shownMax);
});

test("a shell model refuses the order-2 check in the solver's words @pipeline", async ({
  page,
}) => {
  await openExample(page, "plate-with-hole-shell");
  await solve(page);
  await expect(page.getByTestId("order-check-run")).toBeDisabled();
  await expect(page.getByTestId("order-check-refusal")).toHaveText(
    /^Order 2 cannot be checked on this model\. .+/,
  );
});
