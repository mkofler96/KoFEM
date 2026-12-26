// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM community (community/): an uploaded design shown in 3D, its files
// downloaded, opened in the solver and deleted. Each test uploads a design of
// its own, so they can share the server.

import fs from "fs";
import type { APIRequestContext, Page } from "@playwright/test";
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

// Safari keeps a page that was left, with its graphics, and has few to give:
// the view gives its own back whenever it is not on screen, and gets over
// losing them or being refused.
test.describe("graphics", () => {
  /** Counts the WebGL contexts; the first `refusals` requests get none. */
  async function watchGraphics(page: Page, refusals = 0) {
    await page.addInitScript((refused) => {
      const contexts = new Set<WebGL2RenderingContext>();
      const canvases = new Set<HTMLCanvasElement>();
      Object.assign(window, { graphics: contexts });
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        ...args: unknown[]
      ) {
        canvases.add(this);
        if ([...canvases].indexOf(this) < refused) return null;
        const context = Reflect.apply(original, this, args);
        if (context instanceof WebGL2RenderingContext) contexts.add(context);
        return context;
      } as typeof original;
    }, refusals);
  }

  function held(page: Page): Promise<number> {
    return page.evaluate(() => {
      const { graphics } = window as unknown as {
        graphics: Set<WebGL2RenderingContext>;
      };
      return [...graphics].filter((context) => !context.isContextLost()).length;
    });
  }

  function setHidden(page: Page, hidden: boolean): Promise<void> {
    return page.evaluate((value) => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => value,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  }

  /** The size of the canvas's picture: a blank one compresses to little. */
  async function pictureSize(page: Page): Promise<number> {
    return (await page.locator("canvas").screenshot()).length;
  }

  async function open(page: Page, request: APIRequestContext) {
    await page.goto(designUrl(await upload(request, {})));
    await expect.poll(() => held(page)).toBe(1);
    await expect.poll(() => pictureSize(page)).toBeGreaterThan(8000);
  }

  test("are given back when the page is left", async ({ page, request }) => {
    await watchGraphics(page);
    await open(page, request);
    const left = await page.evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      );
      const { graphics } = window as unknown as {
        graphics: Set<WebGL2RenderingContext>;
      };
      // At once: a page kept for the Back button runs no more timers.
      return [...graphics].filter((context) => !context.isContextLost()).length;
    });
    expect(left).toBe(0);
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await expect.poll(() => held(page)).toBe(1);
    await expect.poll(() => pictureSize(page)).toBeGreaterThan(8000);
  });

  test("are given back in a hidden tab, and the view comes back as it was", async ({
    page,
    request,
  }) => {
    await watchGraphics(page);
    await open(page, request);
    const canvas = page.locator("canvas");
    const fitted = await canvas.screenshot();
    await canvas.hover();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("The canvas has no box");
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.3);
    await page.mouse.up();
    await page.mouse.move(0, 0);
    // The turned view, once it has been drawn.
    let before = fitted;
    await expect
      .poll(async () => {
        const last = before;
        before = await canvas.screenshot();
        return before.equals(last) || before.equals(fitted);
      })
      .toBe(false);
    await expect
      .poll(async () => {
        const last = before;
        before = await canvas.screenshot();
        return before.equals(last);
      })
      .toBe(true);

    await setHidden(page, true);
    await expect.poll(() => held(page)).toBe(0);
    await setHidden(page, false);
    await expect.poll(() => held(page)).toBe(1);
    await expect
      .poll(async () => (await canvas.screenshot()).equals(before))
      .toBe(true);
  });

  test("lost while shown are replaced", async ({ page, request }) => {
    await watchGraphics(page);
    await open(page, request);
    await page.evaluate(() => {
      const { graphics } = window as unknown as {
        graphics: Set<WebGL2RenderingContext>;
      };
      for (const context of graphics)
        context.getExtension("WEBGL_lose_context")?.loseContext();
    });
    await expect.poll(() => held(page)).toBe(1);
    await expect.poll(() => pictureSize(page)).toBeGreaterThan(8000);
  });

  test("refused at first are asked for again", async ({ page, request }) => {
    await watchGraphics(page, 1);
    await open(page, request);
  });

  test("refused leave the rest of the page usable, and can be tried again", async ({
    page,
    request,
  }) => {
    await watchGraphics(page, 3);
    await page.goto(designUrl(await upload(request, {})));
    const view = page.getByTestId("model-view");
    await expect(view.getByRole("alert")).toContainText(
      "No 3D view: the browser has no graphics left",
    );
    await expect(
      page.getByRole("link", { name: "Download STEP" }),
    ).toBeVisible();
    await view.getByRole("button", { name: "Try again" }).click();
    await expect.poll(() => held(page)).toBe(1);
    await expect(view.getByRole("alert")).toHaveCount(0);
  });
});
