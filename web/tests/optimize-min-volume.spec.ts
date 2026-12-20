// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: minimum volume on a model that was never optimized starts with a
// limit. Choosing it solves the full part once and fills the compliance limit
// with twice its compliance, the value a finished run would give, and the
// pre-flight no longer asks for it.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoExample } from "./fixtures/app";
import { holdNow, installWorkerGate, releaseGate } from "./fixtures/workerGate";

interface TopOptWindow {
  __kofemStore: {
    getState(): {
      studies: { id: number; kind: string }[];
      densityResult: { fullCompliance?: number } | null;
      activeRun: { kind: string } | null;
    };
  };
}

async function openOptimization(page: Page): Promise<void> {
  await gotoExample(page, "mbb-beam-topopt");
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

test("minimum volume starts at twice the full part's compliance before any run @pipeline", async ({
  page,
}) => {
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  const limit = panel.getByLabel("Compliance ≤");

  await panel.getByRole("button", { name: "Min volume" }).click();
  await expect(limit).not.toHaveValue("");
  const filled = await limit.inputValue();
  expect(Number(filled)).toBeGreaterThan(0);
  await expect(panel.getByText("N·mm", { exact: true })).toBeVisible();
  await expect(panel.getByTestId("check-fail")).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: /Run optimization/ }),
  ).toBeEnabled();

  // The full part a finished run measures gives the same limit.
  await panel.getByRole("button", { name: "Min compliance" }).click();
  await panel.getByRole("button", { name: "Advanced" }).click();
  await panel.getByLabel("Max iters").fill("2");
  await panel.getByRole("button", { name: /Run optimization/ }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as TopOptWindow).__kofemStore.getState()
            .densityResult?.fullCompliance,
      ),
    )
    .toBeGreaterThan(0);
  const fullCompliance = await page.evaluate(
    () =>
      (window as unknown as TopOptWindow).__kofemStore.getState().densityResult
        ?.fullCompliance,
  );
  if (fullCompliance === undefined)
    throw new Error("the finished run measured no full part");
  expect(filled).toBe(String(Number((2 * fullCompliance).toPrecision(2))));
});

test("the full-part solve can be cancelled, and leaves the limit to the user @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  const limit = panel.getByLabel("Compliance ≤");
  const run = panel.getByRole("button", { name: /Run optimization/ });

  // The solve's answer is held, so it is still going when the test cancels.
  await holdNow(page);
  await panel.getByRole("button", { name: "Min volume" }).click();
  await expect(limit).toHaveAttribute("placeholder", "…");
  await expect(run).toBeDisabled();
  await expect(run).toHaveAttribute(
    "title",
    "The full part is being solved for a starting compliance limit.",
  );

  await panel.getByRole("button", { name: "Cancel" }).click();
  await releaseGate(page);
  await expect(panel.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await expect(limit).toHaveValue("");
  await expect(limit).not.toHaveAttribute("placeholder", "…");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as TopOptWindow).__kofemStore.getState().activeRun,
      ),
    )
    .toBeNull();
  // The limit is the user's now: typed, it runs.
  await limit.fill("1e4");
  await expect(run).toBeEnabled();
});

test("with no region left to design, minimum volume solves nothing and leaves the limit to the user @pipeline", async ({
  page,
}) => {
  await openOptimization(page);
  const panel = page.getByTestId("optimize-panel");
  await page.evaluate(() => {
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            properties: { id: number; suppressed?: boolean }[];
            setRegionOptimizationRole(id: number, role: "solid"): void;
          };
        };
      }
    ).__kofemStore;
    for (const { id } of store.getState().properties)
      store.getState().setRegionOptimizationRole(id, "solid");
  });
  await expect(
    panel.getByText(/Every region is set to Keep solid or Keep empty/),
  ).toBeVisible();

  // Note any full-part solve that begins.
  await page.evaluate(() => {
    const recorder = window as unknown as {
      __kofemStore: {
        getState(): { activeRun: { kind: string } | null };
        subscribe(listener: () => void): void;
      };
      __fullPartBegun?: boolean;
    };
    recorder.__fullPartBegun = false;
    recorder.__kofemStore.subscribe(() => {
      if (recorder.__kofemStore.getState().activeRun?.kind === "fullPart")
        recorder.__fullPartBegun = true;
    });
  });
  await panel.getByRole("button", { name: "Min volume" }).click();
  await expect(panel.getByLabel("Compliance ≤")).toBeVisible();
  // React runs the effects of that click before it handles the next one.
  await panel.getByRole("button", { name: "Advanced" }).click();
  await expect(panel.getByLabel("Max iters")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { __fullPartBegun?: boolean }).__fullPartBegun,
    ),
  ).toBe(false);
  await expect(panel.getByLabel("Compliance ≤")).toHaveValue("");
  await expect(panel.getByTestId("optimize-error")).toHaveCount(0);
});
