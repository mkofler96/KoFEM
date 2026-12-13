// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One broken STEP file is one failure (KOF-628): the QA session saw
// "parse_step failed … invalid STEP file" logged 8 times while valid work went
// on. Nothing reads the broken file again: importing a valid part, meshing,
// solving and switching a body to Shell after it leave the one log line.

import path from "node:path";
import { test, expect } from "./coverage";
import { gotoApp, startEmptyAnalysis } from "./fixtures/app";
import { mesh, solve, supportAndLoad } from "./fixtures/bodyModel";
import { setElementType } from "./fixtures/tree";

const FIN_TWO_PARTS = path.resolve("..", "test_files", "fin_two_parts.step");

test("a broken STEP file is reported once, whatever follows @pipeline", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("parse_step failed"))
      failures.push(message.text());
  });
  await gotoApp(page);
  await startEmptyAnalysis(page);
  const input = page.locator('input[type="file"][accept=".stp,.step"]');
  await input.setInputFiles({
    name: "broken.step",
    mimeType: "application/step",
    buffer: Buffer.from("ISO-10303-21;\nHEADER;\nnot a STEP file\n"),
  });
  await expect(page.getByTestId("step-error")).toBeVisible();
  expect(failures).toHaveLength(1);

  await input.setInputFiles(FIN_TWO_PARTS);
  await expect(
    page.getByRole("button").filter({ hasText: "Generate mesh" }),
  ).toBeVisible();
  await mesh(page);
  await supportAndLoad(page, 1);
  await solve(page);
  await setElementType(page, 2, "shell");
  await mesh(page);
  await solve(page);
  expect(failures).toHaveLength(1);
});
