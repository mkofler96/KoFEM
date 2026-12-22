// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Numbers in the German app (KOF-622): one format, the decimal comma, read
// and shown; a probe typed off the surface says where it read; a study's
// "done" line goes with its results.

import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { gotoExample } from "./fixtures/app";

interface Store {
  getState(): {
    studies: { id: number; kind: string }[];
    topOpt: { volumeFraction: string };
    setElementOrder(order: number): void;
  };
}

function store(page: Page) {
  return page.evaluate(() => {
    const model = (window as unknown as { __kofemStore: Store }).__kofemStore;
    return {
      studies: model.getState().studies,
      volumeFraction: model.getState().topOpt.volumeFraction,
    };
  });
}

async function solveExample(page: Page, id: string): Promise<void> {
  await page.goto(`/app/?example=${id}`);
  const run = page.getByRole("button", {
    name: /Statische Berechnung starten/,
  });
  await expect(run).toBeEnabled();
  await run.click();
  await expect(page.getByTestId("colorbar")).toBeVisible();
}

test.describe("German browser", () => {
  test.use({ locale: "de-DE" });

  test("a probe typed with a decimal comma is read, and refused in German off the surface @pipeline", async ({
    page,
  }) => {
    await solveExample(page, "axial-bar");
    // Inside the 100 × 100 mm bar, 49,5 mm from its nearest side: a probe
    // reads the surface, so it is refused with the distance (KOF-665).
    await page.getByTestId("probe-at-x").fill("500,5");
    await page.getByTestId("probe-at-y").fill("50");
    await page.getByTestId("probe-at-z").fill("50,5");
    await page.getByTestId("probe-at-add").click();
    await expect(page.getByTestId("probe-at-error")).toHaveText(
      "Der Punkt liegt 49,5 mm von der Oberfläche des Bauteils entfernt. Eine Sonde liest die Oberfläche: Geben Sie einen Punkt darauf ein.",
    );
    await expect(page.getByTestId("probe-row-1")).toHaveCount(0);

    await page.getByTestId("probe-at-z").fill("100");
    await page.getByTestId("probe-at-add").click();
    await expect(page.getByTestId("probe-row-1")).toBeVisible();
    await expect(page.getByTestId("probe-at-error")).toHaveCount(0);
    // The min and max read with a decimal comma, never a decimal point.
    for (const end of ["min", "max"]) {
      const shown = await page.getByTestId(`probe-value-${end}`).innerText();
      expect(shown).toMatch(/^-?\d,\d{3}e[+-]\d+ /);
    }
  });

  test("a probe on the surface says nothing more @pipeline", async ({
    page,
  }) => {
    await solveExample(page, "axial-bar");
    await page.getByTestId("probe-at-x").fill("500");
    await page.getByTestId("probe-at-y").fill("50");
    await page.getByTestId("probe-at-z").fill("100");
    await page.getByTestId("probe-at-add").click();
    await expect(page.getByTestId("probe-row-1")).toBeVisible();
    await expect(page.getByTestId("probe-snapped-1")).toHaveCount(0);
  });

  test("the volume fraction takes a decimal comma", async ({ page }) => {
    await gotoExample(page, "mbb-beam-topopt");
    const optimization = (await store(page)).studies.find(
      (s) => s.kind === "topopt",
    );
    if (!optimization) throw new Error("the MBB example has no optimization");
    await page.getByTestId(`tree-study-${optimization.id}`).click();
    const fraction = page.getByRole("textbox", { name: "Volumenanteil" });
    // The example saved "0.5"; the German field writes it as German does.
    await expect(fraction).toHaveValue("0,5");
    await fraction.fill("0,3");
    await expect(fraction).toHaveAttribute("aria-invalid", "false");
    // Stored as every language reads it: a file saved here opens in English.
    expect((await store(page)).volumeFraction).toBe("0.3");
    await expect(fraction).toHaveValue("0,3");
  });

  test("a study's done line goes with its results @pipeline", async ({
    page,
  }) => {
    await solveExample(page, "axial-bar");
    const study = (await store(page)).studies.find((s) => s.kind === "static");
    if (!study) throw new Error("the axial bar has no static study");
    await page.getByTestId(`tree-study-${study.id}`).click();
    await expect(page.getByTestId("progress-title")).toHaveText(
      /^Fertig in \d+,\d s$/,
    );
    // The element order is read by the solve: changing it clears the result.
    await page.evaluate(() =>
      (window as unknown as { __kofemStore: Store }).__kofemStore
        .getState()
        .setElementOrder(2),
    );
    await expect(page.getByTestId("analysis-progress")).toHaveCount(0);
  });
});
