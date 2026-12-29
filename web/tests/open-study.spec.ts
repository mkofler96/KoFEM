// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A study file and its CAD file, chosen together, open as a meshed model that
// solves to the published result. What is refused, and what a study sets, is in
// tests/integration/open-study.test.mjs.

import path from "path";
import { test, expect } from "./coverage";
import { gotoApp } from "./fixtures/app";
import { openTree } from "./fixtures/tree";

const site = (name: string) =>
  path.resolve("..", "examples", "gallery", "site", name);
const STUDY = site("cantilever-beam.study.yaml");

test("a study opens with its CAD file and solves @pipeline", async ({
  page,
}) => {
  await gotoApp(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("start-tile-analysis").click();
  await (await chooser).setFiles([STUDY, site("cantilever-beam.step")]);
  await expect(
    page.getByRole("banner").getByText("Cantilever beam under tip load"),
  ).toBeVisible();

  await openTree(page, "static");
  const solve = page
    .getByRole("button")
    .filter({ hasText: "Run static solve" });
  await expect(solve).toBeEnabled();
  await solve.click();
  // Published: 1.904 mm (web/public/examples/results.json).
  await expect(page.getByText(/Max \|u\|/)).toBeVisible();
  await expect(page.getByText(/1\.90\d* mm/).first()).toBeVisible();
});

test("a study without its CAD file says which one it needs", async ({
  page,
}) => {
  await gotoApp(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByTestId("start-tile-analysis").click();
  await (await chooser).setFiles(STUDY);
  await expect(page.getByRole("alert")).toContainText(
    "Choose cantilever-beam.step together with the study",
  );
});
