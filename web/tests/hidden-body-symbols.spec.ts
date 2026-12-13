// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Hiding a body hides its support and load symbols too (KOF-628).
// fin_two_parts.step: the block (body 1) is clamped on top and the fin
// (body 2) is pushed sideways. Hiding the fin takes its load arrow and load
// face away and leaves the block's clamp; showing it brings them back.

import path from "node:path";
import { test, expect } from "./coverage";
import { importStep } from "./fixtures/app";
import { drawnObjects } from "./fixtures/viewport";
import { mesh, supportAndLoad } from "./fixtures/bodyModel";

const FIN_TWO_PARTS = path.resolve("..", "test_files", "fin_two_parts.step");

test("a hidden body's load is not drawn; the other body's support is @pipeline", async ({
  page,
}) => {
  await importStep(page, FIN_TWO_PARTS);
  await mesh(page);
  await supportAndLoad(page, 2);
  expect(await drawnObjects(page, "load-arrow")).toBeGreaterThan(0);
  expect(await drawnObjects(page, "load-face")).toBeGreaterThan(0);
  const clamp = await drawnObjects(page, "bc-face");
  expect(clamp).toBeGreaterThan(0);

  await page.getByTestId("tree-eye-body-2").click();
  expect(await drawnObjects(page, "load-arrow")).toBe(0);
  expect(await drawnObjects(page, "load-face")).toBe(0);
  expect(await drawnObjects(page, "bc-face")).toBe(clamp);

  await page.getByTestId("tree-eye-body-2").click();
  expect(await drawnObjects(page, "load-arrow")).toBeGreaterThan(0);
});
