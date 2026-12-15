// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Face picking needs 3D clicks, so the picked selection is injected
// (fixtures/injectedModel); the load form is driven through the real UI.

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { addBoundary } from "./fixtures/tree";
import { hexBox, openInConstraints, pickFace } from "./fixtures/injectedModel";

async function openBox(page: Page): Promise<number[]> {
  const box = hexBox();
  await openInConstraints(page, box);
  return box.endFace;
}

test("a pressure says on hover that a positive one pushes into the part", async ({
  page,
}) => {
  const endFace = await openBox(page);
  await addBoundary(page, "load");
  await pickFace(page, endFace);
  await page.getByRole("combobox", { name: "Type" }).selectOption("pressure");

  const signHint = page.getByRole("img", {
    name: "A positive pressure pushes into the part; a negative one pulls on it.",
  });
  await expect(signHint).toBeVisible();
  await expect(page.getByText(/p·n̂|work-equivalent/)).toHaveCount(0);

  // Editing the pressure says the same.
  await page.getByRole("button", { name: "Apply Load" }).click();
  await page.getByTitle("Edit load").click();
  await expect(page.getByTestId("load-edit-form")).toBeVisible();
  await expect(signHint).toBeVisible();
});

test("a force on a face says on hover how it is spread", async ({ page }) => {
  const endFace = await openBox(page);
  await addBoundary(page, "load");
  await pickFace(page, endFace);

  await expect(
    page.getByRole("img", {
      name: "Spread evenly over the picked faces, by area.",
    }),
  ).toBeVisible();
  await expect(page.getByText(/work-equivalent/)).toHaveCount(0);
});

test("a moment on a solid node stays visible as text: the form refuses it", async ({
  page,
}) => {
  const endFace = await openBox(page);
  await addBoundary(page, "load");
  await page.getByTestId("pick-geometry-point").click();
  await pickFace(page, [endFace[0]]);
  await page.getByRole("combobox", { name: "Type" }).selectOption("moment");

  await expect(
    page.getByText(
      "a solid mesh node carries no rotation — use a coupling's reference point",
    ),
  ).toBeVisible();
});
