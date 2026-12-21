// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Drives the Optimize panel end to end through the real UI (KOF-232): bootstrap
// the cantilever fixture, open the new Optimize nav step, confirm the pre-flight
// checks gate the run the way Solve's do, adjust the SIMP settings in the panel,
// launch the run, and confirm it streams iteration logs and hands off to Results
// with the density field. The engine/worker path itself is covered at unit level
// by topology-optimize.spec.ts; this test is about the panel and the nav step.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";

function goToOptimizePanel(page: Page) {
  return openTree(page, "topopt");
}

test("Optimize panel: gates, runs, streams logs, hands off to Results @pipeline", async ({
  page,
}) => {
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(msg.text()));
  page.on("pageerror", (e) =>
    console.error(`[optimize-panel] page error: ${e.message}`),
  );

  await bootstrapCantilever(page);
  await goToOptimizePanel(page);

  // The meshed, material-assigned, constrained and loaded cantilever passes
  // every check of its static case, which the pre-flight folds into the
  // static case's one row (KOF-622); the default settings are valid, so
  // nothing else is listed and the run is enabled.
  await expect(page.getByTestId("check-ok")).toHaveCount(1);
  await expect(page.getByTestId("check-ok")).toContainText(/Static case/);
  await expect(page.getByTestId("check-fail")).toHaveCount(0);

  const runButton = page.getByRole("button", { name: /Run optimization/ });
  await expect(runButton).toBeEnabled();

  // A filter radius sized to the beam (elements are 0.1 m) and a small iteration
  // cap keep the run fast and deterministic; the iteration field lives under the
  // collapsible "Advanced" group.
  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("8");

  await runButton.click();

  // A finished run advances to Results, which shows the density view (KOF-233):
  // the threshold slider and the run summary. Here it is enough that the hand-off
  // happened and the density reached the store; the density-field visualization
  // and threshold behaviour are covered by topology-optimize-results.spec.ts.
  await expect(page.getByText("Density threshold")).toBeVisible();
  await expect(page.getByText(/Iterations/)).toBeVisible();

  // The optimizer streamed at least one per-iteration progress line into the
  // shared worker log channel ("[topopt] it N: …").
  expect(logs.some((l) => l.includes("[topopt] it"))).toBe(true);

  // The Results and Optimize nav steps now read as complete (a density exists).
  await goToOptimizePanel(page);
  await expect(
    page.getByText(/Topology optimization needs an applied load/),
  ).toHaveCount(0);
});

// KOF-629: a new optimization leaves the filter radius to the mesh, and says
// in mm which radius that was once a run has used it. Minimum volume opens
// without an error and with its unit.
test("Optimize panel: the filter radius follows the mesh, and minimum volume opens clean @pipeline", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await goToOptimizePanel(page);

  const radius = page.getByLabel("Filter radius", { exact: true });
  await expect(radius).toHaveValue("");
  await expect(radius).toHaveAttribute("placeholder", "auto");
  await expect(page.getByTestId("check-fail")).toHaveCount(0);

  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("4");
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByTestId("topopt-length-scale")).toHaveText(/ mm$/u);
  const used = (await page.getByTestId("topopt-length-scale").innerText())
    .replace(" mm", "")
    .trim();
  await expect(page.getByTestId("topopt-final-compliance")).toContainText(
    "N·mm",
  );

  await goToOptimizePanel(page);
  await expect(
    page.getByLabel("Filter radius", { exact: true }),
  ).toHaveAttribute("placeholder", `auto · ${used}`);

  // Minimum volume starts at twice the full part's compliance of that run,
  // with no error under its field.
  await page.getByRole("button", { name: "Min volume" }).click();
  await expect(page.getByLabel("Compliance ≤")).not.toHaveValue("");
  await expect(page.locator('[class*="fieldError"]')).toHaveCount(0);
  await expect(page.getByText("N·mm", { exact: true })).toBeVisible();
});

test("Optimize panel: invalid volume fraction blocks the run", async ({
  page,
}) => {
  await bootstrapCantilever(page);
  await goToOptimizePanel(page);

  const runButton = page.getByRole("button", { name: /Run optimization/ });
  await expect(runButton).toBeEnabled();

  // A volume fraction outside (0, 1) is rejected with an inline message under
  // the field and the run is disabled — no silent fallback to a default (house
  // rule). The same requirement also surfaces in the pre-flight check row, so
  // target the inline field error specifically.
  await page.getByLabel("Volume fraction", { exact: true }).fill("1.5");
  await expect(
    page
      .locator('[class*="fieldError"]')
      .filter({ hasText: /volume fraction in \(0, 1\)/ }),
  ).toBeVisible();
  await expect(runButton).toBeDisabled();

  // Correcting it re-enables the run.
  await page.getByLabel("Volume fraction", { exact: true }).fill("0.4");
  await expect(runButton).toBeEnabled();
});

test("Optimize panel: a model of two materials runs, each body keeping its own (KOF-415)", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  await page.evaluate(() => {
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            materials: unknown[];
            elements: { propertyId: number }[];
          };
          setState(s: object): void;
        };
      }
    ).__kofemStore;
    const state = store.getState();
    store.setState({
      materials: [
        ...state.materials,
        {
          id: 2,
          name: "Aluminum",
          young: 70e9,
          poisson: 0.33,
          density: 2700,
          color: "#e15759",
        },
      ],
      properties: [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 2 },
      ],
      elements: state.elements.map((e, i) =>
        i % 2 === 0 ? { ...e, propertyId: 2 } : e,
      ),
    });
  });

  await goToOptimizePanel(page);
  // Two materials pass the static case's checks, folded into its row.
  await expect(page.getByTestId("check-fail")).toHaveCount(0);
  await expect(page.getByText(/one design material/)).toHaveCount(0);
  const runButton = page.getByRole("button", { name: /Run optimization/ });
  await expect(runButton).toBeEnabled();

  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("2");
  await runButton.click();
  await expect(page.getByText("Density threshold")).toBeVisible();
});

test("Optimize panel: a non-zero prescribed displacement is blocked", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  // The engine's compliance sensitivity assumes homogeneous supports and rejects
  // any non-zero prescribed displacement, so the pre-flight must catch it.
  await page.evaluate(() => {
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): { constraints: { prescribedValue?: number }[] };
          setState(s: object): void;
        };
      }
    ).__kofemStore;
    const state = store.getState();
    store.setState({
      constraints: state.constraints.map((c, i) =>
        i === 0 ? { ...c, prescribedValue: 0.5 } : c,
      ),
    });
  });

  await goToOptimizePanel(page);
  await expect(
    page.getByText(/Remove non-zero prescribed displacements/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Run optimization/ }),
  ).toBeDisabled();
});

// KOF-236: the max-stress constraint in the panel. Enabling it reveals the
// σ_allow field, which is required (an empty limit blocks the run with an inline
// error — no silent default), shows up in the pre-flight summary, and a run with
// it reports the true max stress in Results next to the aggregated value in the
// convergence plot.
test("Optimize panel: max-stress constraint @pipeline", async ({ page }) => {
  await bootstrapCantilever(page);
  await goToOptimizePanel(page);

  const runButton = page.getByRole("button", { name: /Run optimization/ });
  await expect(runButton).toBeEnabled();

  // The empty limit is asked for in the pre-flight, not flagged under its
  // field as if it were wrong (KOF-629).
  await page.getByTestId("topopt-stress-constraint").check();
  await expect(
    page
      .getByTestId("check-fail")
      .filter({ hasText: /max stress σ_allow > 0/u }),
  ).toBeVisible();
  await expect(page.locator('[class*="fieldError"]')).toHaveCount(0);
  await expect(runButton).toBeDisabled();

  // A deliberately loose limit keeps the run feasible and short.
  await page.getByLabel("σ_vm ≤").fill("1e9");
  await expect(runButton).toBeEnabled();

  // The aggregation controls live under Advanced, only while the constraint is on.
  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect(page.getByLabel("Aggregation P")).toHaveValue("8");
  await page.getByRole("button", { name: "KS", exact: true }).click();
  await expect(page.getByLabel("Aggregation P")).toHaveValue("40");
  await page.getByLabel("Max iters").fill("6");

  await runButton.click();
  await expect(page.getByTestId("topopt-final-max-stress")).toBeVisible();
  // The convergence chart draws the true peak next to the aggregate the
  // constraint bounds, and σ_allow as a line.
  await page.getByTestId("topopt-view-chart").click();
  await page
    .getByTestId("topopt-chart")
    .getByRole("button", { name: "Stress" })
    .click();
  await expect(page.getByTestId("topopt-chart-max-stress")).toBeVisible();
  await expect(page.getByTestId("topopt-chart-bound")).toHaveCount(1);

  // The level-set method has no stress constraint: its toggle disappears, and
  // the pre-flight summary drops the limit (it is neither validated nor sent).
  await openTree(page, "topopt");
  await page.getByRole("button", { name: "Level set", exact: true }).click();
  await expect(page.getByTestId("topopt-stress-constraint")).toHaveCount(0);
  await expect(page.getByText(/σ_vm ≤/u)).toHaveCount(0);
});

// KOF-257: a region set to Keep solid is left out of the design — every one of
// its elements comes back at full density while the rest is optimized.
test("Optimize panel: a Keep solid region stays at full density @pipeline", async ({
  page,
}) => {
  await bootstrapCantilever(page);

  // Split the beam's free half off as Region 2 of the same body, kept solid.
  const kept = await page.evaluate(() => {
    const store = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            elements: {
              id: number;
              type: string;
              nodeIds: number[];
              propertyId: number;
            }[];
            nodes: { id: number; x: number }[];
          };
          setState(partial: Record<string, unknown>): void;
        };
      }
    ).__kofemStore;
    const { elements, nodes } = store.getState();
    const nodeX = new Map(nodes.map((n) => [n.id, n.x]));
    const centreX = (e: { nodeIds: number[] }) =>
      e.nodeIds.reduce((sum, id) => sum + (nodeX.get(id) ?? 0), 0) /
      e.nodeIds.length;
    const next = elements.map((e) =>
      centreX(e) > 0.5 ? { ...e, propertyId: 2 } : e,
    );
    store.setState({
      elements: next,
      properties: [
        { id: 1, materialId: 1, body: 1 },
        { id: 2, materialId: 1, body: 1, optimizationRole: "solid" },
      ],
    });
    return next.map((e) => e.propertyId === 2);
  });
  expect(kept.filter(Boolean).length).toBeGreaterThan(0);

  await goToOptimizePanel(page);
  // The kept half and the solid layer at the loads and supports already fill
  // 60% of the volume; the target leaves the rest of the beam to design.
  await page.getByLabel("Volume fraction", { exact: true }).fill("0.7");
  await page.getByLabel("Filter radius", { exact: true }).fill("0.15");
  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("8");
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Density threshold")).toBeVisible();

  // All-hex model: the design order is the store order. The threshold control
  // already shows the live density while the run goes on, so wait for the
  // final result in the store.
  const readDensity = () =>
    page.evaluate(() =>
      Array.from(
        (
          window as unknown as {
            __kofemStore: {
              getState(): { densityResult: { density: Float64Array } | null };
            };
          }
        ).__kofemStore.getState().densityResult?.density ?? [],
      ),
    );
  await expect.poll(async () => (await readDensity()).length).toBe(kept.length);
  const density = await readDensity();
  expect(density.length).toBe(kept.length);
  expect(density.filter((_, i) => kept[i]).every((d) => d === 1)).toBe(true);
  expect(density.filter((_, i) => !kept[i]).some((d) => d < 1)).toBe(true);
});
