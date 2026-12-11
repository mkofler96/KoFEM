// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KoFEM computes in the browser, so once loaded it keeps working without a
// connection (KOF-395): a service worker precaches the app, both WASM modules
// and the files the start screen shows, and the app is installable.

import type { Page, Response } from "@playwright/test";
import { test, expect } from "./coverage";
import { APP_PATH, gotoApp } from "./fixtures/app";
import { DRIVER_RECIPES } from "./fixtures/local-recipes";
import {
  buildByHand,
  probeValue,
  readoutName,
  snapshot,
} from "./fixtures/recipe";
import {
  startReleaseServer,
  type ReleaseServer,
} from "./fixtures/releaseServer";

test.use({ serviceWorkers: "allow" });

// The service worker controls the page once its precache is complete: it
// takes control only after every file of the build is stored.
async function waitUntilOfflineReady(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          navigator.serviceWorker === undefined
            ? "no service worker API"
            : navigator.serviceWorker.controller === null
              ? "not controlled"
              : "controlled",
        ),
      { message: "the app's service worker takes control of the page" },
    )
    .toBe("controlled");
}

test("after one visit, the app imports, meshes and solves with the network off @pipeline", async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error("the Playwright config sets no baseURL");
  const origin = new URL(baseURL).origin;

  await gotoApp(page);
  await waitUntilOfflineReady(page);

  await context.setOffline(true);
  // Every response of the app's own origin from here on must come from the
  // service worker's cache: the network is off.
  const fromNetwork: string[] = [];
  page.on("response", (response: Response) => {
    const url = new URL(response.url());
    if (url.origin === origin && !response.fromServiceWorker())
      fromNetwork.push(response.url());
  });

  const start = Date.now();
  await page.reload();
  await expect(page.getByRole("banner")).toBeVisible();
  const loadSeconds = (Date.now() - start) / 1000;

  // A full import, mesh, supports, load and solve through the UI, on a bar
  // whose tip extension has a closed form: δ = P·L / (E·A).
  const { recipe, tolPct } = DRIVER_RECIPES["bar-force"];
  const report = await buildByHand(page, recipe);
  const value = probeValue(await snapshot(page), recipe.readout.probe);
  const { reference } = recipe.readout;
  console.log(
    `[offline] reload ${loadSeconds.toFixed(1)} s; ${readoutName(recipe.readout)} = ${value} mm ` +
      `(closed form ${reference} mm) — ${Object.entries(report.seconds)
        .map(([stage, s]) => `${stage} ${s.toFixed(1)} s`)
        .join(", ")}`,
  );
  expect(Math.abs((value - reference) / reference) * 100).toBeLessThanOrEqual(
    tolPct,
  );
  expect(fromNetwork).toEqual([]);

  // The cache holds the app's own files only: no analytics, no other host.
  const cached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys())
      for (const request of await (await caches.open(name)).keys())
        urls.push(request.url);
    return urls;
  });
  expect(cached.length).toBeGreaterThan(0);
  expect(cached.filter((url) => new URL(url).origin !== origin)).toEqual([]);
});

// Chrome evaluates installability only outside incognito, so this test runs
// in a persistent profile rather than Playwright's default context.
test("the app passes Chrome's installability check", async ({
  playwright,
  launchOptions,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("the Playwright config sets no baseURL");
  const context = await playwright.chromium.launchPersistentContext(
    testInfo.outputPath("profile"),
    { ...launchOptions, baseURL, locale: "en-US" },
  );
  try {
    const page = await context.newPage();
    await gotoApp(page);
    await waitUntilOfflineReady(page);
    const cdp = await context.newCDPSession(page);
    const manifest = (await cdp.send("Page.getAppManifest")) as {
      url: string;
      errors: { message: string }[];
    };
    expect(manifest.errors).toEqual([]);
    expect(new URL(manifest.url).pathname).toBe("/app/manifest.webmanifest");
    const { installabilityErrors } = await cdp.send(
      "Page.getInstallabilityErrors",
    );
    expect(installabilityErrors).toEqual([]);
  } finally {
    await context.close();
  }
});

// Whether and when Chrome fires beforeinstallprompt is the browser's choice
// (the headless shell never does), so the test fires it as Chrome would.
test("when the browser offers installation, Install opens its dialog", async ({
  page,
}) => {
  await gotoApp(page);
  const install = page.getByTestId("install-app");
  await expect(install).toHaveCount(0);
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, {
      prompt: async () => {
        (window as unknown as { installPrompted: boolean }).installPrompted =
          true;
      },
      userChoice: Promise.resolve({ outcome: "accepted" }),
    });
    window.dispatchEvent(event);
  });
  await expect(install).toHaveAttribute("title", "Install app");
  await install.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { installPrompted?: boolean }).installPrompted,
      ),
    )
    .toBe(true);
  // A prompt can be shown once: the button goes until the browser offers again.
  await expect(install).toHaveCount(0);
});

// The build version and cache of the worker that controls the page.
function servedBuild(
  page: Page,
): Promise<{ version: string; caches: string[] }> {
  return page.evaluate(async () => {
    const controller = navigator.serviceWorker.controller;
    if (!controller) throw new Error("the page has no service worker");
    const version = await new Promise<string>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ version: string }>) =>
        resolve(event.data.version);
      controller.postMessage({ type: "manifest" }, [channel.port2]);
    });
    return { version, caches: await caches.keys() };
  });
}

const NEXT_RELEASE = "0123456789abcdef";

const checkForUpdate = (page: Page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) throw new Error("no service worker is registered");
    await registration.update();
  });

// Releases are deployed on a server of their own (fixtures/releaseServer.ts).
const release = test.extend<{ server: ReleaseServer }>({
  server: async ({}, use) => {
    const server = await startReleaseServer();
    await use(server);
    await server.close();
  },
});

release(
  "a new release is stored beside the running one and taken over on reload",
  async ({ page, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    const first = await servedBuild(page);
    expect(first.caches).toEqual([`kofem-app-${first.version}`]);

    server.deploy(NEXT_RELEASE);
    await checkForUpdate(page);
    const prompt = page.getByTestId("update-prompt");
    await expect(prompt).toHaveText(/A new version of KoFEM is ready\./);
    // Until the user reloads, the page runs on its own build, from its cache.
    expect((await servedBuild(page)).version).toBe(first.version);

    // The page reloads itself once the next release has taken over.
    const reloaded = page.waitForEvent("load");
    await prompt.getByRole("button", { name: "Reload" }).click();
    await reloaded;
    expect((await servedBuild(page)).version).toBe(NEXT_RELEASE);
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(prompt).toBeHidden();
    // The previous build's cache is gone with it: one build, one cache.
    expect((await servedBuild(page)).caches).toEqual([
      `kofem-app-${NEXT_RELEASE}`,
    ]);
  },
);

release(
  "a reload while the next release waits keeps that release's cache",
  async ({ page, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    const first = await servedBuild(page);

    server.deploy(NEXT_RELEASE);
    await checkForUpdate(page);
    const prompt = page.getByTestId("update-prompt");
    await expect(prompt).toHaveText(/A new version of KoFEM is ready\./);

    // The browser's own reload, not the prompt's: the running build answers
    // it and must not delete the cache the waiting release takes over with.
    await page.reload();
    await expect(prompt).toHaveText(/A new version of KoFEM is ready\./);
    expect((await servedBuild(page)).version).toBe(first.version);
    expect((await servedBuild(page)).caches.sort()).toEqual(
      [`kofem-app-${first.version}`, `kofem-app-${NEXT_RELEASE}`].sort(),
    );

    // With the network off, the next release can only come from its cache.
    await page.context().setOffline(true);
    const reloaded = page.waitForEvent("load");
    await prompt.getByRole("button", { name: "Reload" }).click();
    await reloaded;
    expect((await servedBuild(page)).version).toBe(NEXT_RELEASE);
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(prompt).toBeHidden();
  },
);

release(
  "a tab left on the previous release says so instead of mixing versions",
  async ({ page, context, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    const other = await context.newPage();
    await other.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(other);
    const previous = (await servedBuild(page)).version;

    server.deploy(NEXT_RELEASE);
    await checkForUpdate(page);
    const reloaded = page.waitForEvent("load");
    await page
      .getByTestId("update-prompt")
      .getByRole("button", { name: "Reload" })
      .click();
    await reloaded;
    expect((await servedBuild(page)).version).toBe(NEXT_RELEASE);

    // The other tab still runs the previous build; its worker now serves the
    // next one. It asks for a reload rather than load the next build's files.
    await expect(other.getByTestId("update-prompt")).toContainText(
      "KoFEM was updated in another tab.",
    );
    // Until it does, the previous build's cache stays for its own chunks.
    expect((await servedBuild(page)).caches.sort()).toEqual(
      [`kofem-app-${previous}`, `kofem-app-${NEXT_RELEASE}`].sort(),
    );
    // Once that tab is gone, the next page load clears the previous build.
    await other.close();
    await page.reload();
    await expect
      .poll(async () => (await servedBuild(page)).caches)
      .toEqual([`kofem-app-${NEXT_RELEASE}`]);
  },
);

test("offline before the app is stored, the engine status says to connect once", async ({
  page,
  context,
}) => {
  // The network drops while the engine downloads, on the first visit.
  await context.route(/kofem_wasm_emcc[^/]*\.wasm$/, async (route) => {
    await context.setOffline(true);
    await route.abort("internetdisconnected");
  });
  await gotoApp(page);
  await expect(page.getByTestId("engine-error")).toContainText(
    "offline — connect once to store KoFEM",
  );
});
