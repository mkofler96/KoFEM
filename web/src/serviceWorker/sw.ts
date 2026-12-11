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
// only then does it take over. The previous build's cache goes once no
// other window may still run that build and no newer release is pending.

import {
  APP_PAGE,
  cacheName,
  cachesToDelete,
  checkAppPage,
  isAppCache,
  precacheTarget,
  previousBuildAsset,
  type PrecacheManifest,
  type WorkerRequest,
} from "./precache";

declare const self: ServiceWorkerGlobalScope;
declare const __KOFEM_PRECACHE__: PrecacheManifest;

const manifest = __KOFEM_PRECACHE__;
const CACHE = cacheName(manifest.version);

// Store every file of the build, or none: a failed fetch or an integrity
// mismatch fails the install, the half-filled cache is deleted, and the
// running build stays in charge. A cache of this name that already exists
// belongs to a worker of the same version and is never deleted here.
async function precache(): Promise<void> {
  const existed = await caches.has(CACHE);
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(
      manifest.files.map(async (file) => {
        const request =
          file.integrity === null
            ? new Request(file.url, { cache: "no-cache" })
            : new Request(file.url, { integrity: file.integrity });
        const response = await fetch(request);
        if (!response.ok)
          throw new Error(
            `${file.url} answered HTTP ${response.status} while storing KoFEM build ${manifest.version}.`,
          );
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
    precache().then(() => {
      if (self.registration.active === null) return self.skipWaiting();
      return undefined;
    }),
  );
});

// Delete the other builds' caches once no other window may still run them
// and no newer release needs its own.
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

// A stored file missing from this build's cache means the cache was cleared
// under a running worker. The network then answers: an asset's hashed name
// fixes its bytes, so it is this build's file, not another release's.
async function answer(request: Request, target: string): Promise<Response> {
  const cache = await caches.open(CACHE);
  const stored = await cache.match(target);
  if (stored !== undefined) return stored;
  console.error(
    `[sw] ${target} is missing from the cache of KoFEM build ${manifest.version}; fetching it.`,
  );
  return fetch(request);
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
    event.respondWith(answer(request, target));
    // A page load is when the windows may have dropped to one.
    if (request.mode === "navigate") event.waitUntil(deleteStaleCaches());
    return;
  }
  if (previousBuildAsset(manifest, origin, request))
    event.respondWith(answerPrevious(request));
});

self.addEventListener("message", (event) => {
  const message = event.data as WorkerRequest;
  if (message.type === "activate") {
    event.waitUntil(self.skipWaiting());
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
