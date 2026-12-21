// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Drives the topology-optimization RESULT view end to end through the real UI
// (KOF-233): bootstrap the cantilever, run a short optimization, then assert the
// Results view shows the density field (its legend), the convergence plot from
// the returned history, and that moving the density threshold changes how many
// elements are visible — the emerged-shape reveal. The worker/engine path and
// the Optimize panel itself are covered by topology-optimize.spec.ts and
// optimize-panel.spec.ts; this test is about the density result visualization.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

function goToOptimizePanel(page: Page) {
  return openTree(page, "topopt");
}

// The slider's onChange calls setDensityThreshold(parseFloat(value)); driving it
// through the store exercises the same state path the viewport and the readout
// both read, without the React controlled-range-input event plumbing.
function setThreshold(page: Page, value: number) {
  return page.evaluate((v) => {
    (
      window as unknown as {
        __kofemStore: { getState(): { setDensityThreshold(x: number): void } };
      }
    ).__kofemStore
      .getState()
      .setDensityThreshold(v);
  }, value);
}

function densityLength(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: {
            getState(): { densityResult: { density: Float64Array } | null };
          };
        }
      ).__kofemStore.getState().densityResult?.density.length ?? 0,
  );
}

// Parse the "N / total" readout down to its visible count.
async function visibleCount(page: Page): Promise<number> {
  const text = await page.getByTestId("visible-element-count").textContent();
  const n = Number((text ?? "").trim().split("/")[0].trim());
  return n;
}

test("TO results: density field renders, threshold reveals the shape, convergence plot present @pipeline", async ({
  page,
}) => {
  page.on("pageerror", (e) =>
    console.error(`[to-results] page error: ${e.message}`),
  );

  await bootstrapCantilever(page);
  await goToOptimizePanel(page);

  // A filter radius sized to the beam and a small iteration cap keep the run
  // fast and deterministic (mirrors optimize-panel.spec.ts).
  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("10");

  await page.getByRole("button", { name: /Run optimization/ }).click();

  // Hand-off to Results with the density view, live while the run goes; wait
  // for the finished run.
  await expect(page.getByText("Run summary")).toBeVisible();
  await expect(page.getByText("Density threshold")).toBeVisible();

  // The density field is on screen: its legend mounts only when a density run is
  // the active result in the Results view.
  await expect(page.getByTestId("density-colorbar")).toBeVisible();

  // The convergence chart, drawn from the returned history in place of the 3D
  // view (at least one point); then back to the density in 3D.
  await page.getByTestId("topopt-view-chart").click();
  const plot = page.getByTestId("topopt-chart");
  await expect(plot).toBeVisible();
  expect(Number(await plot.getAttribute("data-points"))).toBeGreaterThanOrEqual(
    1,
  );
  await page.getByTestId("topopt-view-density").click();
  await expect(page.getByTestId("density-colorbar")).toBeVisible();

  const total = await densityLength(page);
  expect(total).toBeGreaterThan(0);

  // At threshold 0 every element is kept; the readout equals the element count.
  await setThreshold(page, 0);
  await expect(page.getByTestId("visible-element-count")).toHaveText(
    `${total} / ${total}`,
  );
  const countAll = await visibleCount(page);

  // Raising the threshold hides the low-density elements, so fewer are visible —
  // the emerged-shape reveal. A near-1 cutoff must keep strictly fewer than all.
  await setThreshold(page, 0.99);
  await expect.poll(() => visibleCount(page)).toBeLessThan(countAll);

  // Export the thresholded shape (KOF-239): a well-formed, non-empty binary STL
  // whose triangle count matches its byte length.
  await setThreshold(page, 0.5);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export shape as STL" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/_topopt_t0\.50\.stl$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const stl = Buffer.concat(chunks);
  const triangles = stl.readUInt32LE(80);
  expect(triangles).toBeGreaterThan(0);
  expect(stl.length).toBe(84 + 50 * triangles);
  // Outward winding: the divergence-theorem volume Σ v0·(v1×v2)/6 is positive.
  let volume = 0;
  for (let t = 0; t < triangles; t++) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = Array.from(
      { length: 9 },
      (_, k) => stl.readFloatLE(84 + t * 50 + 12 + k * 4),
    );
    volume +=
      (ax * (by * cz - bz * cy) -
        ay * (bx * cz - bz * cx) +
        az * (bx * cy - by * cx)) /
      6;
  }
  expect(volume).toBeGreaterThan(0);
});

// Live density during the run (KOF-240): while the optimizer runs, Results →
// Density draws each streamed iteration's density. Record every store update of the
// live field before completion and check the viewport saw several iterations
// and a changing visible-element count at a fixed cutoff — the shape emerging.
test("TO live density: the viewport updates per iteration during the run @pipeline", async ({
  page,
}) => {
  page.on("pageerror", (e) =>
    console.error(`[to-live] page error: ${e.message}`),
  );

  await bootstrapCantilever(page);
  await goToOptimizePanel(page);
  await setThreshold(page, 0.5);

  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("15");
  await page.getByLabel("Tolerance").fill("0.0001");

  await page.evaluate(() => {
    type LiveState = {
      mode: string;
      activeRun: { kind: string } | null;
      liveDensity: { it: number; density: Float64Array } | null;
    };
    const win = window as unknown as {
      __kofemStore: {
        subscribe(cb: (s: LiveState) => void): () => void;
      };
      __liveSeen: { it: number; visible: number; mode: string }[];
    };
    win.__liveSeen = [];
    win.__kofemStore.subscribe((s) => {
      if (s.activeRun?.kind !== "optimize" || !s.liveDensity) return;
      const seen = win.__liveSeen;
      if (seen.length > 0 && seen[seen.length - 1].it === s.liveDensity.it)
        return;
      let visible = 0;
      for (const d of s.liveDensity.density) if (d >= 0.5) visible++;
      seen.push({ it: s.liveDensity.it, visible, mode: s.mode });
    });
  });

  await page.getByRole("button", { name: /Run optimization/ }).click();

  // The cantilever optimizes in well under a second, too fast to catch the live
  // view on screen reliably, so the store subscription above is the record.
  // The run draws live on Results → Density, where it goes as it starts; the
  // live field is cleared when it ends.
  await expect(page.getByText("Run summary")).toBeVisible();

  const seen = await page.evaluate(
    () =>
      (
        window as unknown as {
          __liveSeen: { it: number; visible: number; mode: string }[];
        }
      ).__liveSeen,
  );
  expect(seen.length).toBeGreaterThan(1);
  expect(seen.every((s) => s.mode === "results")).toBe(true);
  for (let i = 1; i < seen.length; i++)
    expect(seen[i].it).toBeGreaterThan(seen[i - 1].it);
  expect(new Set(seen.map((s) => s.visible)).size).toBeGreaterThan(1);

  const liveAfter = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { liveDensity: unknown } };
        }
      ).__kofemStore.getState().liveDensity,
  );
  expect(liveAfter).toBeNull();
});

// KOF-629: the optimizer accepts a peak stress within 2 % above its limit
// (STRESS_LIMIT_SLACK), as a run that ended at 120.9 MPa against 120 did.
// The run summary says it is above, rather than leave the user to compare.
test("TO results: a peak stress above its limit is pointed out", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await page.evaluate(() => {
    type Entry = {
      it: number;
      objective: number;
      compliance: number;
      volume: number;
      max_change: number;
      stress: number;
      max_stress: number;
    };
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            elements: unknown[];
            setStressConstraint(on: boolean): void;
            setTopOptSetting(field: "maxStress", value: string): void;
            setDensityResult(result: {
              density: Float64Array;
              history: Entry[];
              outcome: "converged" | "limit" | "cancelled";
              iterations: number;
            }): void;
            showTopOptResult(): void;
          };
        };
      }
    ).__kofemStore.getState();
    store.setStressConstraint(true);
    store.setTopOptSetting("maxStress", "120");
    const entry = (it: number, peak: number): Entry => ({
      it,
      objective: 80,
      compliance: 80,
      volume: 0.5,
      max_change: 0.005,
      stress: peak / 120,
      max_stress: peak,
    });
    store.setDensityResult({
      density: new Float64Array(store.elements.length).fill(0.5),
      history: [entry(1, 118.9), entry(2, 120.9)],
      outcome: "converged",
      iterations: 2,
    });
    store.showTopOptResult();
  });
  await expect(page.getByTestId("topopt-stress-above-limit")).toHaveText(
    "The peak stress 120.9 MPa is above the limit 120 MPa.",
  );
});
