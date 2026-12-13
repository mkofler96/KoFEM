// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The app's service worker (KOF-395), built to /sw.js by
// vite-service-worker.ts with this build's precache manifest compiled in.
// It is registered at the site root because the solver worker runs from
// /assets/: a worker's own requests (the engine, the Rust module) are
// controlled by the registration whose scope holds the worker's script
// (Service Workers, W3C, "Handle Fetch": a worker's script is a
// non-subresource request, https://www.w3.org/TR/service-workers/#handle-fetch).
// Each file is fetched with its Subresource Integrity hash (W3C SRI,
// https://www.w3.org/TR/SRI/), so the browser refuses bytes the build did
// not produce.
//
// Lifecycle: the first install takes over at once, there being no older
// build to mix with. A later release installs into its own cache and waits
// until the user chooses to reload (lib/offline.ts asks with "activate");
// only then does it take over. It needs no such choice from a page that
// already runs that release and is the app's only window (KOF-614). The
// previous build's cache goes once no other window may still run that build
// and no newer release is pending.
//
// A cache can be lost under its worker: a worker from before #774 deletes
// that of the release that waits. Then page loads come from the network until
// the app has the build stored again ("store") or a newer one takes over.

import {
  APP_PAGE,
  cacheName,
  cachesToDelete,
  checkAppPage,
  isAppCache,
  isAppWindow,
  missingFrom,
  precacheTarget,
  previousBuildAsset,
  type PrecacheEntry,
  type PrecacheManifest,
  type WorkerRequest,
} from "./precache";

declare const self: ServiceWorkerGlobalScope;
declare const __KOFEM_PRECACHE__: PrecacheManifest;

const manifest = __KOFEM_PRECACHE__;
const CACHE = cacheName(manifest.version);

async function fetchFile({
  url,
  integrity,
}: PrecacheEntry): Promise<Response> {
  const response = await fetch(
    integrity === null
      ? new Request(url, { cache: "no-cache" })
      : new Request(url, { integrity }),
  );
  if (!response.ok)
    throw new Error(
      `${url} answered HTTP ${response.status} while storing KoFEM build ${manifest.version}.`,
    );
  return response;
}

// Store the files the build's cache lacks: all of them on install. A failed
// fetch or an integrity mismatch fails the install, the half-filled cache is
// deleted, and the running build stays in charge. A cache of this name that
// already exists belongs to a worker of the same version and is never deleted
// here.
async function storeBuild(): Promise<void> {
  const existed = await caches.has(CACHE);
  const missing = await missingFrom(caches, manifest);
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(
      missing.map(async (file) => {
        const response = await fetchFile(file);
        if (file.url === APP_PAGE)
          checkAppPage(manifest, await response.clone().text());
        await cache.put(file.url, response);
      }),
    );
  } catch (error) {
    if (!existed) await caches.delete(CACHE);
    throw error;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    storeBuild().then(() => {
      if (self.registration.active === null) return self.skipWaiting();
      return undefined;
    }),
  );
});

async function deleteStaleCaches(): Promise<void> {
  const windows = await self.clients.matchAll({ type: "window" });
  const names = await caches.keys();
  // Read after the names: a release whose cache is among them was already
  // installing when they were listed.
  const { installing, waiting } = self.registration;
  const stale = cachesToDelete(names, manifest.version, {
    windows: windows.length,
    updatePending: installing !== null || waiting !== null,
  });
  await Promise.all(stale.map((name) => caches.delete(name)));
}

self.addEventListener("activate", (event) => {
  event.waitUntil(deleteStaleCaches().then(() => self.clients.claim()));
});

// Not `cache.match`: opening a cache that was deleted would create it again.
function storedFile(target: string): Promise<Response | undefined> {
  return caches.match(target, { cacheName: CACHE });
}

// The network answers for a file that is missing from the cache: an asset's
// hashed name fixes its bytes, so it is this build's file, not another
// release's.
async function answerFile(request: Request, target: string): Promise<Response> {
  const stored = await storedFile(target);
  if (stored !== undefined) return stored;
  console.error(
    `[sw] ${target} is missing from the cache of KoFEM build ${manifest.version}; fetching it.`,
  );
  return fetch(request);
}

// The stored page runs only with the files it loads, and once a newer release
// is deployed the server has them no more. So the network also answers for
// the page while any file is missing; the app then settles which release it
// got and whose worker it needs (lib/offline.ts).
async function answerPage(request: Request): Promise<Response> {
  const stored = await storedFile(APP_PAGE);
  const missing = await missingFrom(caches, manifest);
  if (stored !== undefined && missing.length === 0) return stored;
  console.error(
    `[sw] the cache of KoFEM build ${manifest.version} lacks ${missing.length} of ${manifest.files.length} files; fetching the app page.`,
  );
  try {
    return await fetch(request);
  } catch (error) {
    // Offline, what is stored is all there is.
    if (stored !== undefined) return stored;
    throw error;
  }
}

// Another build's hashed asset, for a tab still running that build: from
// the cache that holds it, else from the network as without a worker.
async function answerPrevious(request: Request): Promise<Response> {
  for (const name of await caches.keys()) {
    if (!isAppCache(name) || name === CACHE) continue;
    const stored = await (await caches.open(name)).match(request);
    if (stored !== undefined) return stored;
  }
  return fetch(request);
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const origin = self.location.origin;
  const target = precacheTarget(manifest, origin, request);
  if (target !== null) {
    if (request.mode === "navigate") {
      event.respondWith(answerPage(request));
      // A page load is when the windows may have dropped to one.
      event.waitUntil(deleteStaleCaches());
    } else {
      event.respondWith(answerFile(request, target));
    }
    return;
  }
  if (previousBuildAsset(manifest, origin, request))
    event.respondWith(answerPrevious(request));
});

async function activateIfAlone(): Promise<void> {
  // This worker waits, so it controls none of them.
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const running = windows.filter((client) => isAppWindow(client.url));
  if (running.length <= 1) await self.skipWaiting();
}

self.addEventListener("message", (event) => {
  const message = event.data as WorkerRequest;
  if (message.type === "activate") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (message.type === "activate-if-alone") {
    event.waitUntil(activateIfAlone());
    return;
  }
  if (message.type === "store") {
    event.waitUntil(
      storeBuild().catch((error: unknown) => {
        // Offline, or a newer release was deployed: the next page load
        // tries again, or gets that release.
        console.warn("[sw] the build could not be stored again:", error);
      }),
    );
    return;
  }
  if (message.type === "manifest") {
    const [port] = event.ports;
    if (port === undefined)
      throw new Error("a manifest request carries no reply port");
    port.postMessage(manifest);
    return;
  }
  throw new Error(
    `the service worker got an unknown message: ${JSON.stringify(message)}`,
  );
});
