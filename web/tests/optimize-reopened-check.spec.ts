// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-671: a topology design that no longer joins its load to its supports
// says so when its file is reopened. A file from before the check was saved
// does not read as "converged" until the check has been made again.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { TERMS_STORAGE_KEY } from "../src/lib/terms";
import { gotoApp } from "./fixtures/app";
import { bootstrapCantilever } from "./fixtures/cantilever";
import { openTree } from "./fixtures/tree";
import { holdNow, installWorkerGate, releaseGate } from "./fixtures/workerGate";
import { editMeta } from "./support/analysis-meta.mjs";

// Optimize the cantilever to `volumeFraction` and save the analysis. Two
// elements across its section leave a crisp design little to hold together
// by: at half the volume it falls apart, at 0.9 it does not.
async function savedDesign(
  page: Page,
  volumeFraction: string,
  configure: () => Promise<void> = () => Promise.resolve(),
): Promise<string> {
  await bootstrapCantilever(page);
  await openTree(page, "topopt");
  await configure();
  await page.getByLabel("Volume fraction").fill(volumeFraction);
  await page.getByRole("button", { name: /Run optimization/ }).click();
  await expect(page.getByText("Run summary")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save analysis" }).click();
  const chunks: Buffer[] = [];
  for await (const chunk of await (await download).createReadStream())
    chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

// The same file as v0.8.0 wrote it.
const withoutCheck = (saved: string): string =>
  editMeta(saved, (meta: { topOptRun: Record<string, unknown> }) => {
    delete meta.topOptRun.loadPathBroken;
    delete meta.topOptRun.lengthScale;
    delete meta.topOptRun.fullCompliance;
  });

async function open(page: Page, text: string): Promise<void> {
  await page.getByTestId("load-analysis-input").setInputFiles({
    name: "design.vtu",
    mimeType: "application/xml",
    buffer: Buffer.from(text),
  });
  await page.getByTestId("tree-plot-1").click();
  await expect(page.getByText("Run summary")).toBeVisible();
}

const broken = (page: Page) => page.getByTestId("topopt-load-path-broken");
const converged = (page: Page) => page.getByTestId("topopt-converged");

test("a broken design reopens with its warning @pipeline", async ({ page }) => {
  const saved = await savedDesign(page, "0.5");
  await expect(broken(page)).toContainText("The design falls apart");
  const warning = await broken(page).innerText();

  await gotoApp(page);
  await open(page, saved);
  await expect(broken(page)).toHaveText(warning);
  await expect(converged(page)).toHaveCount(0);
});

test("a broken design from an older file is checked again on opening @pipeline", async ({
  page,
}) => {
  await installWorkerGate(page);
  const saved = await savedDesign(page, "0.5");
  const warning = await broken(page).innerText();

  await gotoApp(page);
  // The check's answer is held: until it comes nothing is claimed.
  await holdNow(page);
  await open(page, withoutCheck(saved));
  await expect(
    page.getByRole("status", { name: /^Checking whether the design/ }),
  ).toHaveText("…");
  await expect(converged(page)).toHaveCount(0);
  await releaseGate(page);

  await expect(broken(page)).toHaveText(warning);
  await expect(converged(page)).toHaveCount(0);
});

test("a sound design from an older file reads as converged once checked @pipeline", async ({
  page,
}) => {
  const saved = await savedDesign(page, "0.9");
  await expect(converged(page)).toBeVisible();

  await gotoApp(page);
  await open(page, withoutCheck(saved));
  await expect(converged(page)).toBeVisible();
  const check = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: {
            getState(): { densityResult: { loadPathBroken?: boolean } };
          };
        }
      ).__kofemStore.getState().densityResult.loadPathBroken,
  );
  expect(check).toBe(false);
});

test("without the Terms agreed to, an older design says it is unchecked @pipeline", async ({
  page,
}) => {
  const saved = await savedDesign(page, "0.5");
  await page.evaluate((key) => localStorage.removeItem(key), TERMS_STORAGE_KEY);

  await gotoApp(page);
  await open(page, withoutCheck(saved));
  const unchecked = page.getByTestId("topopt-load-path-unchecked");
  await expect(unchecked).toContainText("Not checked");
  await expect(converged(page)).toHaveCount(0);
  // Opening a file asks nothing; starting the check does.
  const terms = page.getByRole("dialog", { name: "Terms of Use" });
  await expect(terms).toHaveCount(0);

  await unchecked.getByRole("button", { name: "Check now" }).click();
  await terms.getByRole("button", { name: "I agree" }).click();
  await expect(broken(page)).toContainText("The design falls apart");
  await expect(unchecked).toHaveCount(0);
});

test("an older level set stopped by the iteration limit says it is unchecked too @pipeline", async ({
  page,
}) => {
  const saved = await savedDesign(page, "0.5", async () => {
    await page.getByRole("button", { name: "Level set", exact: true }).click();
    await page.getByRole("button", { name: "Advanced" }).click();
    await page.getByLabel("Max iters").fill("2");
  });
  await page.evaluate((key) => localStorage.removeItem(key), TERMS_STORAGE_KEY);

  await gotoApp(page);
  await open(page, withoutCheck(saved));
  await expect(page.getByTestId("topopt-not-converged")).toBeVisible();
  const unchecked = page.getByTestId("topopt-load-path-unchecked");
  await unchecked.getByRole("button", { name: "Check now" }).click();
  await page
    .getByRole("dialog", { name: "Terms of Use" })
    .getByRole("button", { name: "I agree" })
    .click();
  await expect(unchecked).toHaveCount(0);
  await expect(broken(page)).toHaveCount(0);
  await expect(page.getByTestId("topopt-not-converged")).toBeVisible();
});
