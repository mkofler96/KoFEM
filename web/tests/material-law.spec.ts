// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Each material's law (KOF-503), chosen in its editor: linear elastic by
// default, Neo-Hookean on request. (The analysis file leaves linear elastic
// out, so a file that never chose a law is unchanged; analysis-file unit
// tests cover that.) A large-deformation solve
// takes each material's law; under the cantilever example's small load
// Neo-Hookean agrees with the linear solve.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { waitForStore } from "./fixtures/app";

interface StoreWindow {
  __kofemStore: {
    getState(): {
      stepBytes: Uint8Array | null;
      activeRun: { kind: string } | null;
      materials: { id: number; law: string }[];
      result: {
        displacements: Float64Array;
        run?: {
          largeDeformation: { increments: number } | null;
          materials: { id: number; law: string }[];
        };
      } | null;
      setMode(mode: "solve"): void;
    };
  };
}

async function openCantilever(page: Page) {
  await page.goto("/app/?example=cantilever-beam");
  await waitForStore(page);
  await page.waitForFunction(
    () =>
      (window as unknown as StoreWindow).__kofemStore.getState().stepBytes !==
      null,
    null,
  );
}

function storedLaw(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as StoreWindow).__kofemStore.getState().materials[0]
        .law,
  );
}

async function chooseLaw(page: Page, law: string) {
  await page.getByTestId("tree-material-1").click();
  await page.getByTestId("material-law").selectOption(law);
  await page.getByRole("button", { name: "Save", exact: true }).click();
}

async function solve(page: Page) {
  await page.getByRole("button", { name: /Run static solve/ }).click();
  await page.waitForFunction(() => {
    const st = (window as unknown as StoreWindow).__kofemStore.getState();
    return st.activeRun === null && st.result !== null;
  }, null);
  return page.evaluate(() => {
    const { result } = (
      window as unknown as StoreWindow
    ).__kofemStore.getState();
    return {
      displacements: Array.from(result?.displacements ?? []),
      laws: result?.run?.materials.map((material) => material.law) ?? [],
    };
  });
}

const largest = (values: number[]) =>
  values.reduce((max, value) => Math.max(max, Math.abs(value)), 0);

test("a material's law is chosen in its editor, linear elastic by default @pipeline", async ({
  page,
}) => {
  await openCantilever(page);
  await page.getByTestId("tree-material-1").click();
  await expect(page.getByTestId("material-law")).toHaveValue("linearElastic");
  expect(await storedLaw(page)).toBe("linearElastic");

  await chooseLaw(page, "neoHookean");
  await expect(page.getByTestId("material-law")).toHaveValue("neoHookean");
  expect(await storedLaw(page)).toBe("neoHookean");

  await chooseLaw(page, "linearElastic");
  await expect(page.getByTestId("material-law")).toHaveValue("linearElastic");
  expect(await storedLaw(page)).toBe("linearElastic");
});

test("a large-deformation solve takes the Neo-Hookean law and agrees with the linear solve under a small load @pipeline", async ({
  page,
}) => {
  await openCantilever(page);
  const linear = await solve(page);
  await chooseLaw(page, "neoHookean");
  await page.evaluate(() =>
    (window as unknown as StoreWindow).__kofemStore.getState().setMode("solve"),
  );
  await page.getByTestId("large-deformation").check();
  await page.getByTestId("load-increments").fill("2");
  const neoHookean = await solve(page);
  expect(neoHookean.laws).toEqual(["neoHookean"]);
  const tip = largest(linear.displacements);
  expect(tip).toBeGreaterThan(0);
  expect(Math.abs(largest(neoHookean.displacements) - tip) / tip).toBeLessThan(
    0.02,
  );
});
