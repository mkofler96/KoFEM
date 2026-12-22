// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM community (community/): an uploaded design shown in 3D, its files
// downloaded, opened in the solver and deleted. Each test uploads a design of
// its own, so they can share the server.

import fs from "fs";
import type { APIRequestContext } from "@playwright/test";
import {
  API_PATH,
  designUrl,
  type DesignManifest,
  type UploadResult,
} from "../src/community/contract";
import { test, expect } from "./coverage";
import { fixturePath } from "./fixtures/app";

const STEP = fs.readFileSync(fixturePath("fin_two_parts.step"));
const PNG = fs.readFileSync("public/favicon-32x32.png");

async function upload(
  request: APIRequestContext,
  over: Partial<DesignManifest>,
): Promise<string> {
  const manifest: DesignManifest = {
    title: "Two fins",
    description: "",
    artifactUrl: null,
    licence: null,
    note: null,
    model: "fins.step",
    picture: "look.png",
    parts: [],
    ...over,
  };
  const file = (name: string, buffer: Buffer) => ({
    name,
    mimeType: "application/octet-stream",
    buffer,
  });
  const response = await request.post(`${API_PATH}/designs`, {
    multipart: {
      manifest: JSON.stringify(manifest),
      "file:fins.step": file("fins.step", STEP),
      "file:look.png": file("look.png", PNG),
    },
  });
  expect(response.status()).toBe(201);
  return ((await response.json()) as UploadResult).id;
}

test("a design is listed with its picture and opens in 3D", async ({
  page,
  request,
}) => {
  await upload(request, { title: "Listed fins" });
  await page.goto("/community/");
  const card = page.getByRole("link", { name: "Listed fins" }).first();
  await expect
    .poll(() =>
      card
        .locator("img")
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(32);
  await card.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Listed fins",
  );
  await expect(page.getByTestId("model-view")).toHaveAttribute(
    "data-state",
    "ready",
  );
  await expect(page.locator("canvas")).toBeVisible();
});

test("a part can be picked and its file downloaded", async ({
  page,
  request,
}) => {
  const id = await upload(request, {
    parts: [
      {
        name: "Part 1",
        quantity: 2,
        material: "PETG",
        process: "3D print",
        bought: false,
        files: ["fins.step"],
      },
    ],
  });
  await page.goto(designUrl(id));
  const part = page.getByRole("button", { name: "Part 1 × 2" });
  await expect(part).toContainText("PETG · 3D print");
  await part.click();
  await expect(part).toHaveAttribute("aria-pressed", "true");
  // Offered once: with its part, not again in a list of files.
  await expect(page.locator('a[href$="/fins.step"]')).toHaveCount(2);
  await expect(page.getByRole("link", { name: "look.png" })).toBeVisible();

  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download Part 1 as STEP" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("fins.step");
  expect(fs.readFileSync(await file.path()).equals(STEP)).toBe(true);
});

test("a part the 3D file does not hold says so", async ({ page, request }) => {
  const part = {
    quantity: 1,
    material: null,
    process: null,
    bought: false,
    files: [],
  };
  const id = await upload(request, {
    parts: [
      { ...part, name: "Part 1" },
      { ...part, name: "Prat 2" },
    ],
  });
  await page.goto(designUrl(id));
  await expect(page.getByRole("button", { name: "Part 1" })).toBeVisible();
  await expect(
    page.getByRole("listitem").filter({ hasText: "Prat 2" }),
  ).toContainText("Not in the 3D view");
  await expect(page.getByRole("button", { name: "Prat 2" })).toHaveCount(0);
});

test("a design opens in the solver", async ({ page, request }) => {
  const id = await upload(request, {});
  await page.goto(designUrl(id));
  await page.getByRole("link", { name: "Analyse in KoFEM" }).click();
  await expect(page.getByRole("banner")).toContainText("fins");
});

test("a file the 3D view cannot read is said so", async ({ page, request }) => {
  const id = await upload(request, {});
  await page.route("**/fins.step", (route) =>
    route.fulfill({ body: "ISO-10303-21; nothing" }),
  );
  await page.goto(designUrl(id));
  await expect(page.getByRole("alert")).toContainText("No 3D view");
});

test("a deleted design is gone", async ({ page, request }) => {
  const id = await upload(request, { title: "Fins to delete" });
  await page.goto(designUrl(id));
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete design" }).click();
  await expect(page.getByRole("heading", { name: "Designs" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Fins to delete" })).toHaveCount(
    0,
  );
});
