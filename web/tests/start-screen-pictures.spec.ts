// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { APP_PATH, gotoApp, gotoExample } from "./fixtures/app";

// The start screen's pictures (KOF-625): small copies made for the tile, of
// the visible tiles only, and none when an example link opens a model.

// Every picture of an example or a sample the page requests.
function recordPictures(page: Page): string[] {
  const pictures: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.resourceType() === "image" &&
      /^\/(examples|samples)\//.test(path)
    )
      pictures.push(path);
  });
  return pictures;
}

// The tiles each section shows: one row, as many as its grid has columns.
async function visibleTiles(page: Page): Promise<number> {
  const screen = page.getByTestId("start-screen");
  await expect(screen.getByRole("region", { name: "NAFEMS" })).toBeVisible();
  return screen.evaluate((root) => {
    let tiles = 0;
    for (const list of root.querySelectorAll("ul")) {
      const columns = getComputedStyle(list).gridTemplateColumns.split(" ");
      const examples = list.querySelectorAll("li").length;
      tiles += Math.min(columns.length, examples);
    }
    return tiles;
  });
}

// The start screen's pictures, once every one has loaded.
async function loadedPictures(page: Page) {
  const images = page.getByTestId("start-screen").locator("img");
  await expect
    .poll(() =>
      images.evaluateAll((all) =>
        all.every((img) => (img as HTMLImageElement).naturalWidth > 0),
      ),
    )
    .toBe(true);
  return images.evaluateAll((all) =>
    all.map((element) => {
      const img = element as HTMLImageElement;
      return {
        src: new URL(img.src).pathname,
        natural: { width: img.naturalWidth, height: img.naturalHeight },
        box: { width: img.clientWidth, height: img.clientHeight },
      };
    }),
  );
}

test("the start screen loads the small pictures of its visible tiles only", async ({
  page,
}) => {
  const requested = recordPictures(page);
  await gotoApp(page);
  const shown = await visibleTiles(page);
  const pictures = await loadedPictures(page);

  expect(pictures).toHaveLength(shown);
  expect(requested.sort()).toEqual(pictures.map((p) => p.src).sort());
  for (const { src, natural, box } of pictures) {
    expect(src).toMatch(/\.tile\.webp$/);
    // Drawn whole in its box (object-fit: contain), each picture has at
    // least twice the pixels it covers: sharp on a high-resolution display.
    const drawn = Math.min(
      box.width / natural.width,
      box.height / natural.height,
    );
    expect(drawn, src).toBeLessThanOrEqual(0.5);
  }
});

test("a wider window shows more tiles and loads their pictures", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  const requested = recordPictures(page);
  await gotoApp(page);
  const narrow = await visibleTiles(page);
  await loadedPictures(page);
  expect(requested).toHaveLength(narrow);

  await page.setViewportSize({ width: 1900, height: 900 });
  // The rows take up the new width in a render after the resize.
  await expect.poll(() => visibleTiles(page)).toBeGreaterThan(narrow);
  const wide = await visibleTiles(page);
  await expect.poll(async () => (await loadedPictures(page)).length).toBe(wide);
  expect(requested).toHaveLength(wide);
});

test("an example link opens its model without loading the start screen's pictures", async ({
  page,
}) => {
  const requested = recordPictures(page);
  await gotoExample(page, "cantilever-beam");
  await expect(page.getByTestId("start-screen")).toBeHidden();
  expect(requested).toEqual([]);
  expect(page.url()).toContain(`${APP_PATH}?example=`);
});
