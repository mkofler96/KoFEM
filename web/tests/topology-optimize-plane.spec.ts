// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-611: a 2D model optimizes in its plane. The plate with a hole of
// plane-2d.spec.ts, made 2D plane stress on its top face, fixed on one edge
// and sheared along the opposite one, runs SIMP from the Optimize panel: the
// design domain is its triangles, and Results shows one density per triangle
// as the density field, with the smooth view drawn in the plane.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { importStepText } from "./fixtures/split";
import { addBoundary, openBody, openTree } from "./fixtures/tree";
import { clickModelAt, lookFrom } from "./fixtures/viewport";
import { plateWithHoleStep } from "../../examples/gallery/step-prism.mjs";

const HOLE = 10;
const HALF = 50;
const THICKNESS = 5;
const PLATE = plateWithHoleStep(HOLE, HALF, THICKNESS, "Plate with a hole");

interface DensityState {
  triangles: number;
  density: number[];
  converged: boolean | null;
}

function densityState(page: Page): Promise<DensityState> {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            elements: { type: string }[];
            densityResult: {
              density: Float64Array;
              converged: boolean;
            } | null;
          };
        };
      }
    ).__kofemStore.getState();
    return {
      triangles: state.elements.filter((e) => e.type === "CPLANE3").length,
      density: Array.from(state.densityResult?.density ?? []),
      converged: state.densityResult?.converged ?? null,
    };
  });
}

async function plateIn2D(page: Page): Promise<void> {
  await importStepText(page, PLATE);
  await openBody(page, 1);
  await page.getByTestId("body-type-1").selectOption("planeStress");
  await page.getByTestId("plane-basis-pick-face").click();
  await lookFrom(page, [0, 0, 1]);
  await clickModelAt(page, [30, 30, THICKNESS]);
  await expect(page.getByTestId("body-plane-thickness-1")).toHaveValue("5");

  await openTree(page, "add-mesh");
  await page.getByTestId("max-element-size").fill("5");
  await page.getByTestId("min-element-size").fill("1");
  await page.getByTestId("mesh-generate").click();
  await expect(page.getByTestId("mesh-summary")).toBeVisible();

  // Fixed on the y = −50 edge, sheared along +x on the y = +50 edge.
  await lookFrom(page, [0, 0, 1]);
  await addBoundary(page, "bc");
  await page.getByTestId("pick-geometry-edge").click();
  await clickModelAt(page, [0, -(HALF - 1), THICKNESS]);
  await page.getByRole("button", { name: "Apply support" }).click();

  await addBoundary(page, "load");
  await page.getByTestId("pick-geometry-edge").click();
  await clickModelAt(page, [0, HALF - 1, THICKNESS]);
  const inputs = page.locator('[data-testid^="load-component-"]');
  for (const [k, value] of ["1000", "0", "0"].entries())
    await inputs.nth(k).fill(value);
  await page.getByRole("button", { name: "Apply Load" }).click();
}

test("a 2D plate optimizes in its plane, one density per triangle @pipeline", async ({
  page,
}) => {
  await plateIn2D(page);
  await openTree(page, "topopt");

  const { triangles } = await densityState(page);
  expect(triangles).toBeGreaterThan(0);
  await expect(page.getByText(`${triangles} 2D triangles`)).toBeVisible();

  await page.getByRole("button", { name: "Advanced" }).click();
  await page.getByLabel("Max iters").fill("15");
  const run = page.getByRole("button", { name: /Run optimization/ });
  await expect(run).toBeEnabled();
  await run.click();

  await expect(page.getByText("Run summary")).toBeVisible();
  await expect(page.getByTestId("density-colorbar")).toBeVisible();
  const result = await densityState(page);
  expect(result.density).toHaveLength(triangles);
  expect(result.density.every((d) => d >= 0 && d <= 1)).toBe(true);
  // The design is no longer uniform: material moved to the load path.
  expect(
    Math.max(...result.density) - Math.min(...result.density),
  ).toBeGreaterThan(0.5);
  // Every triangle shows at threshold 0.
  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: { getState(): { setDensityThreshold(x: number): void } };
      }
    ).__kofemStore
      .getState()
      .setDensityThreshold(0),
  );
  await expect(page.getByTestId("visible-element-count")).toHaveText(
    `${triangles} / ${triangles}`,
  );
});

// A 2D model is not offered the level set (KOF-629). A setup that chose it
// anyway, as a saved analysis can, is refused in the checklist, and the
// method choice stays until it is back on SIMP.
test("a 2D model refuses the level-set method in the checklist @pipeline", async ({
  page,
}) => {
  await plateIn2D(page);
  await openTree(page, "topopt");
  const levelSet = page.getByRole("button", { name: "Level set", exact: true });
  await expect(levelSet).toHaveCount(0);

  await page.evaluate(() =>
    (
      window as unknown as {
        __kofemStore: {
          getState(): { setTopOptMethod(method: "level_set"): void };
        };
      }
    ).__kofemStore
      .getState()
      .setTopOptMethod("level_set"),
  );
  await expect(
    page.getByText(
      "The level-set method optimizes solid models only. Use SIMP to optimize a 2D model.",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Run optimization/ }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "SIMP", exact: true }).click();
  await expect(levelSet).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Run optimization/ }),
  ).toBeEnabled();
});
