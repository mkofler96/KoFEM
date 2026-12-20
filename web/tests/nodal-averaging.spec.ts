// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";

// How a stress is averaged at the nodes (KOF-428): the Results panel offers
// each kind of element by the method that reads it best (the default), the
// mean, patch recovery or each element’s own values, an averaging
// threshold and, with several bodies, averaging across them; the colour map,
// the legend and the min and max all read the choice.

interface Averaging {
  method: string;
  threshold: number;
  acrossBodies: boolean;
}

function readAveraging(page: import("@playwright/test").Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { resultAveraging: Averaging } };
        }
      ).__kofemStore.getState().resultAveraging,
  );
}

async function legendMax(page: import("@playwright/test").Page) {
  const text = await page.getByTestId("colorbar-tick-0").innerText();
  return Number(text.replace(/^[≥≤]\s*/u, ""));
}

test("a stress plot is averaged by element type, the mean, patch recovery or not at all", async ({
  page,
}) => {
  await page.goto("/app/?example=axial-bar");
  await expect(page.locator("nav")).toBeVisible();
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();

  // A displacement is given at the nodes: nothing to average.
  await page.getByTestId("plot-field").selectOption("Ux");
  await expect(page.getByTestId("nodal-averaging")).toHaveCount(0);

  await page.getByTestId("plot-field").selectOption("Von Mises stress");
  const method = page.getByTestId("nodal-averaging");
  await expect(method).toHaveValue("element");
  await expect(method.locator("option:checked")).toHaveText("Automatic");
  expect(await readAveraging(page)).toEqual({
    method: "element",
    threshold: 1,
    acrossBodies: true,
  });
  await expect(page.getByTestId("averaging-threshold")).toHaveValue("100");

  // Unaveraged: each element's own values, no threshold to set.
  await method.selectOption("none");
  await expect(page.getByTestId("averaging-threshold")).toHaveCount(0);
  expect((await readAveraging(page)).method).toBe("none");
  await expect(page.getByTestId("colorbar")).toBeVisible();
  expect(await legendMax(page)).toBeGreaterThan(0);

  // The least-squares fit (patch recovery), with the threshold back.
  await method.selectOption("patch");
  await expect(page.getByTestId("averaging-threshold")).toHaveValue("100");
  expect((await readAveraging(page)).method).toBe("patch");
  await expect(page.getByTestId("colorbar")).toBeVisible();

  // The mean, up to half the range.
  await method.selectOption("mean");
  await page.getByTestId("averaging-threshold").fill("50");
  await expect
    .poll(async () => (await readAveraging(page)).threshold)
    .toBeCloseTo(0.5, 12);
  expect((await readAveraging(page)).method).toBe("mean");

  // A share above 100 % is flagged and not applied.
  await page.getByTestId("averaging-threshold").fill("150");
  await expect(page.getByTestId("averaging-threshold")).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  expect((await readAveraging(page)).threshold).toBeCloseTo(0.5, 12);
});
