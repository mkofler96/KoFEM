// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: cancelling a topology optimization keeps its last design, marked
// "Cancelled at iteration N — not converged", with "Run again". It never
// reads as converged: not on Results, not in the 3D view, not on the chart,
// not in the exported shape's name (KOF-666). The run is cancelled while the
// gate holds the worker's messages after iteration 2, so the cancel lands
// part-way at a known iteration.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoExample } from "./fixtures/app";
import {
  holdAfter,
  holdNow,
  installWorkerGate,
  releaseGate,
  waitUntilHeld,
} from "./fixtures/workerGate";

interface TopOptWindow {
  __kofemStore: {
    getState(): {
      studies: { id: number; kind: string }[];
      densityResult: {
        outcome: string;
        iterations: number;
        history: unknown[];
        levelSet?: Float64Array;
      } | null;
      activeRun: { kind: string } | null;
    };
  };
}

async function openOptimization(page: Page): Promise<void> {
  await gotoExample(page, "mbb-beam-topopt");
  await openStudy(page);
}

// The Optimize panel of the example's optimization, from the model tree.
async function openStudy(page: Page): Promise<void> {
  const id = await page.evaluate(
    () =>
      (window as unknown as TopOptWindow).__kofemStore
        .getState()
        .studies.find((s) => s.kind === "topopt")?.id,
  );
  if (id === undefined) throw new Error("the MBB example has no optimization");
  await page.getByTestId(`tree-study-${id}`).click();
  await expect(page.getByTestId("optimize-panel")).toBeVisible();
}

const design = (page: Page) =>
  page.evaluate(() => {
    const kept = (window as unknown as TopOptWindow).__kofemStore.getState()
      .densityResult;
    return kept === null
      ? null
      : {
          outcome: kept.outcome,
          iterations: kept.iterations,
          history: kept.history.length,
          levelSet: kept.levelSet !== undefined,
        };
  });

for (const method of ["SIMP", "Level set"] as const) {
  test(`a cancelled ${method} run keeps its last design, marked as not converged, and runs again @pipeline`, async ({
    page,
  }) => {
    await installWorkerGate(page);
    await openOptimization(page);
    const panel = page.getByTestId("optimize-panel");
    await panel.getByRole("button", { name: method, exact: true }).click();
    await panel.getByRole("button", { name: "Advanced" }).click();
    await panel.getByLabel("Max iters").fill("4");

    await holdAfter(page, { progress: { it: 2 } });
    await panel.getByRole("button", { name: /Run optimization/ }).click();
    await waitUntilHeld(page);
    const status = page.getByTestId("topopt-run-status");
    await expect(status).toHaveText("Optimizing · iteration 2 of 4");

    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await releaseGate(page);

    // The panel says where the run was cancelled, and offers Run again.
    const cancelled = "Cancelled at iteration 2 — not converged";
    await expect(page.getByTestId("topopt-cancelled-notice")).toContainText(
      cancelled,
    );
    const runAgain = page.getByTestId("topopt-cancelled");
    await expect(runAgain).toHaveAccessibleName("Run again");
    await expect(page.getByTestId("topopt-converged")).toHaveCount(0);
    // So does the 3D view of its design.
    await expect(page.getByTestId("design-cancelled")).toHaveText(cancelled);
    expect(await design(page)).toEqual({
      outcome: "cancelled",
      iterations: 2,
      history: 2,
      levelSet: method === "Level set",
    });

    // The chart says so too, in place of the 3D view.
    await page.getByTestId("topopt-view-chart").click();
    await expect(page.getByTestId("topopt-chart-status")).toHaveText(cancelled);
    await expect(page.getByTestId("design-cancelled")).toHaveCount(0);
    await page.getByTestId("topopt-view-density").click();

    // The exported shape's name says it was cancelled.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export shape as STL" }).click();
    expect((await download).suggestedFilename()).toContain("_cancelled_it2");

    // Run again starts a fresh run with the same limit.
    await runAgain.click();
    await expect(page.getByTestId("topopt-cancelled")).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as TopOptWindow).__kofemStore.getState()
              .activeRun,
        ),
      )
      .toBeNull();
    const rerun = await design(page);
    expect(rerun?.outcome).not.toBe("cancelled");
    expect(rerun?.iterations).toBeLessThanOrEqual(4);
    expect(rerun?.history).toBeGreaterThan(2);
  });
}

// KOF-666: a new run does not show the previous run's summary, design or
// chart while it waits for its first iteration.
test("a new run clears the previous run's design until its first iteration @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  await panel.getByRole("button", { name: "Advanced" }).click();
  await panel.getByLabel("Max iters").fill("2");
  await panel.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Run summary")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as TopOptWindow).__kofemStore.getState().activeRun,
      ),
    )
    .toBeNull();

  await openStudy(page);
  await holdNow(page);
  await panel.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByTestId("topopt-run-status")).toHaveText(
    "Optimizing · starting",
  );
  await expect(page.getByText("Run summary")).toHaveCount(0);
  expect(await design(page)).toBeNull();
  await page.getByTestId("topopt-view-chart").click();
  await expect(page.getByTestId("topopt-chart")).toHaveAttribute(
    "data-points",
    "0",
  );

  await releaseGate(page);
  await expect(page.getByText("Run summary")).toBeVisible();
});
