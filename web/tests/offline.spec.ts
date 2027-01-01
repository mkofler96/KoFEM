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

  // The start screen shows its pictures from the cache (KOF-625).
  const startScreen = page.getByTestId("start-screen");
  await expect(
    startScreen.getByRole("region", { name: "NAFEMS" }),
  ).toBeVisible();
  await expect
    .poll(() =>
      startScreen
        .locator("img")
        .evaluateAll((all) =>
          all.every((img) => (img as HTMLImageElement).naturalWidth > 0),
        ),
    )
    .toBe(true);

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
  // The start screen's small pictures, not the pages' full-size figures.
  const paths = cached.map((url) => new URL(url).pathname);
  expect(paths).toContain("/examples/cantilever-beam.tile.webp");
  expect(
    paths.filter((path) => /^\/(examples|samples)\/.*\.png$/.test(path)),
  ).toEqual([]);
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

// The release the page itself runs: the server names its scripts after it.
function pageRelease(page: Page): Promise<string | undefined> {
  return page.evaluate(
    () =>
      document
        .querySelector('script[type="module"][src^="/assets/"]')
        ?.getAttribute("src")
        ?.match(/-([0-9a-f]{16})\.js$/)?.[1],
  );
}

// The build version of the worker that waits to take over, or null.
function waitingBuild(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const waiting = registration?.waiting;
    if (!waiting) return null;
    return new Promise<string>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ version: string }>) =>
        resolve(event.data.version);
      waiting.postMessage({ type: "manifest" }, [channel.port2]);
    });
  });
}

// Whether `release` controls the page, with none waiting or installing. Read
// from the registration and the caches alone: Chromium activates a waiting
// release only once the worker in control is idle, and a message to that
// worker each poll would keep it busy. Before the page has asked for the
// release, the old worker is in control with none waiting too; the caches tell
// the two apart, as the release stores its own and deletes the replaced one's
// when it takes over.
function takenOver(page: Page, release: string): Promise<boolean> {
  return page.evaluate(async (cache) => {
    const registration = await navigator.serviceWorker.getRegistration();
    const stored = await caches.keys();
    return (
      stored.length === 1 &&
      stored[0] === cache &&
      registration !== undefined &&
      registration.installing === null &&
      registration.waiting === null &&
      registration.active !== null &&
      registration.active === navigator.serviceWorker.controller
    );
  }, `kofem-app-${release}`);
}

// Ask the waiting release to take over unless another tab runs the app, as
// a page that already runs it does; resolves with whether it did.
function takeOverIfAlone(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const waiting = registration?.waiting;
    if (!waiting) throw new Error("no release waits to take over");
    return new Promise<boolean>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<boolean>) =>
        resolve(event.data);
      waiting.postMessage({ type: "activate-if-alone" }, [channel.port2]);
    });
  });
}

// The paths of every file in the app's caches.
function storedFiles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys())
      for (const request of await (await caches.open(name)).keys())
        paths.push(new URL(request.url).pathname);
    return paths.sort();
  });
}

// A mark on the running page, which a reload would wipe like unsaved work.
const markPage = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.dataset.unsavedWork = "true";
  });
const pageIsMarked = (page: Page) =>
  page.evaluate(() => document.documentElement.dataset.unsavedWork === "true");

const NEXT_RELEASE = "0123456789abcdef";
const LATER_RELEASE = "fedcba9876543210";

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
  "Reload opens the next release even when the page never hears that it took over",
  async ({ page, server }) => {
    // Chromium can drop the takeover (lib/requestsQuiet.ts). Here the page
    // misses its event, which leaves it waiting in the same way.
    await page.addInitScript(() =>
      navigator.serviceWorker.addEventListener("controllerchange", (event) =>
        event.stopImmediatePropagation(),
      ),
    );
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    server.deploy(NEXT_RELEASE);
    await checkForUpdate(page);
    const reloaded = page.waitForEvent("load");
    await page
      .getByTestId("update-prompt")
      .getByRole("button", { name: "Reload" })
      .click();
    await reloaded;
    expect(await pageRelease(page)).toBe(NEXT_RELEASE);
    expect((await servedBuild(page)).version).toBe(NEXT_RELEASE);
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

// KOF-614: Reload in the "updated in another tab" state opened the page of
// the worker in control, never the release that waits; the message stayed.
release(
  "in a tab left behind, one reload opens the newest release",
  async ({ page, context, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    const other = await context.newPage();
    await other.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(other);

    server.deploy(NEXT_RELEASE);
    await checkForUpdate(page);
    const reloaded = page.waitForEvent("load");
    await page
      .getByTestId("update-prompt")
      .getByRole("button", { name: "Reload" })
      .click();
    await reloaded;
    await expect(page.getByRole("banner")).toBeVisible();
    await markPage(page);
    const prompt = other.getByTestId("update-prompt");
    await expect(prompt).toContainText("KoFEM was updated in another tab.");

    // Yet another release is stored and waits.
    server.deploy(LATER_RELEASE);
    await checkForUpdate(page);
    await expect.poll(() => waitingBuild(other)).toBe(LATER_RELEASE);
    await expect(prompt).toContainText("KoFEM was updated in another tab.");

    const otherReloaded = other.waitForEvent("load");
    await prompt.getByRole("button", { name: "Reload" }).click();
    await otherReloaded;
    await expect(other.getByRole("banner")).toBeVisible();
    expect(await pageRelease(other)).toBe(LATER_RELEASE);
    expect((await servedBuild(other)).version).toBe(LATER_RELEASE);
    await expect(prompt).toBeHidden();

    // The first tab keeps running, and says it was updated.
    await expect(page.getByTestId("update-prompt")).toContainText(
      "KoFEM was updated in another tab.",
    );
    expect(await pageIsMarked(page)).toBe(true);

    // Once it is gone, the replaced releases' caches go too.
    await page.close();
    await other.reload();
    await expect
      .poll(async () => (await servedBuild(other)).caches)
      .toEqual([`kofem-app-${LATER_RELEASE}`]);
  },
);

// KOF-614: a worker from before #774 deletes the cache of the
// release that waits, which then takes over with nothing stored. The next
// deploy's page reaches the browser from the network, under that worker.
// The next release is stored either before the newer page loads, as in the
// issue, where every load then reported "updated in another tab", or while
// it loads.
const DAMAGE: [string, (page: Page) => Promise<void>, "before" | "while"][] = [
  [
    "an emptied cache",
    (page) =>
      page.evaluate(async () => {
        for (const name of await caches.keys()) await caches.delete(name);
      }),
    "before",
  ],
  [
    "a cache without its entry script",
    (page) =>
      page.evaluate(async () => {
        const script = document.querySelector<HTMLScriptElement>(
          'script[type="module"][src^="/assets/"]',
        );
        if (!script) throw new Error("the page has no entry script");
        for (const name of await caches.keys())
          await (await caches.open(name)).delete(script.src);
      }),
    "while",
  ],
];
for (const [damage, inflict, stored] of DAMAGE)
  release(
    `a newer page under a worker with ${damage}, its release stored ${stored} it loads, gets that release's worker and no message`,
    async ({ page, server }) => {
      await page.goto(`${server.origin}${APP_PATH}`);
      await waitUntilOfflineReady(page);
      await inflict(page);

      server.deploy(NEXT_RELEASE);
      if (stored === "before") {
        await checkForUpdate(page);
        await expect.poll(() => waitingBuild(page)).toBe(NEXT_RELEASE);
      }
      await page.reload();
      await expect(page.getByRole("banner")).toBeVisible();
      expect(await pageRelease(page)).toBe(NEXT_RELEASE);
      await markPage(page);

      // Its own release takes over, and the replaced one's cache goes.
      await expect.poll(() => takenOver(page, NEXT_RELEASE)).toBe(true);
      await expect
        .poll(() => servedBuild(page))
        .toEqual({
          version: NEXT_RELEASE,
          caches: [`kofem-app-${NEXT_RELEASE}`],
        });
      await expect(page.getByTestId("update-prompt")).toBeHidden();
      expect(await pageIsMarked(page)).toBe(true);

      // And stays gone: the page and its worker agree from now on.
      await page.reload();
      await expect(page.getByRole("banner")).toBeVisible();
      expect((await servedBuild(page)).version).toBe(NEXT_RELEASE);
      await expect(page.getByTestId("update-prompt")).toBeHidden();
    },
  );

release(
  "a worker with an emptied cache is not replaced under another open tab",
  async ({ page, context, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    const other = await context.newPage();
    // The deploy takes away the scripts a tab starts its engine from. With the
    // engine's binary asked for, it has them.
    const started = other.waitForResponse(/kofem_wasm_emcc[^/]*\.wasm$/);
    await other.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(other);
    await started;
    await markPage(other);
    const first = (await servedBuild(other)).version;
    await DAMAGE[0][1](page);

    server.deploy(NEXT_RELEASE);
    const toldToWait = page.waitForEvent("console", (message) =>
      message.text().includes("waits to take over until no other tab"),
    );
    await page.reload();
    await expect(page.getByRole("banner")).toBeVisible();
    expect(await pageRelease(page)).toBe(NEXT_RELEASE);

    // The page's own release is stored and waits, as the other tab is open.
    await expect.poll(() => waitingBuild(page)).toBe(NEXT_RELEASE);
    expect(await takeOverIfAlone(page)).toBe(false);
    expect(await waitingBuild(page)).toBe(NEXT_RELEASE);

    expect((await servedBuild(other)).version).toBe(first);
    expect(await pageIsMarked(other)).toBe(true);
    await expect(other.getByTestId("update-prompt")).toHaveText(
      /A new version of KoFEM is ready\./,
    );
    // Nor is there anything to ask of the tab that has the newest page.
    await expect(page.getByTestId("update-prompt")).toBeHidden();

    // Once the other tab is gone, the next page load hands over. Only after
    // this load has asked: a reload within milliseconds of the release taking
    // over can be left without an answer by Chromium (KOF-672).
    await toldToWait;
    await other.close();
    await page.reload();
    await expect.poll(() => takenOver(page, NEXT_RELEASE)).toBe(true);
    await expect
      .poll(() => servedBuild(page))
      .toEqual({
        version: NEXT_RELEASE,
        caches: [`kofem-app-${NEXT_RELEASE}`],
      });
    await expect(page.getByTestId("update-prompt")).toBeHidden();
  },
);

release(
  "a worker with an emptied cache stores its release again",
  async ({ page, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    const complete = await storedFiles(page);
    expect(complete).toContain(APP_PATH);
    await DAMAGE[0][1](page);
    expect(await storedFiles(page)).toEqual([]);

    await page.reload();
    await expect.poll(() => storedFiles(page)).toEqual(complete);
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(page.getByTestId("update-prompt")).toBeHidden();
  },
);

release(
  "a worker missing a file still opens its stored page when the server fails",
  async ({ page, context, server }) => {
    await page.goto(`${server.origin}${APP_PATH}`);
    await waitUntilOfflineReady(page);
    await page.evaluate(async () => {
      for (const name of await caches.keys())
        await (await caches.open(name)).delete("/favicon.ico");
    });

    // The worker asks the server for the page, which fails; what is stored
    // still runs.
    await context.route(`${server.origin}${APP_PATH}`, (route) =>
      route.fulfill({ status: 503, body: "Service Unavailable" }),
    );
    await page.reload();
    await expect(page.getByRole("banner")).toBeVisible();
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
