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
// only then does it take over. A page that already runs the waiting release
// needs no reload, and asks it to take over if no other window runs the app
// ("activate-if-alone", KOF-614). The previous build's cache goes once no
// other window may still run that build and no newer release is pending.
//
// A cache can lose files under its running worker: a worker from before
// #774 deleted the cache of the release that waited. Until the build is
// stored again, page loads come from the network.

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

function appPageEntry(): PrecacheEntry {
  const entry = manifest.files.find((file) => file.url === APP_PAGE);
  if (entry === undefined)
    throw new Error(
      `the precache manifest of KoFEM build ${manifest.version} lacks ${APP_PAGE}`,
    );
  return entry;
}

async function fetchFile({ url, integrity }: PrecacheEntry): Promise<Response> {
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

// Store the files the build's cache lacks: every file on install, the lost
// ones when the cache was emptied under this worker. The app page is fetched
// first: once a newer release is deployed it loads other scripts, and the
// server no longer has this build's, so nothing more is fetched. A failed
// fetch or an integrity mismatch fails the install, a cache this call
// created is deleted, and the running build stays in charge. A cache of this
// name that already existed belongs to a worker of the same version and is
// never deleted here.
async function storeBuild(): Promise<void> {
  const page = await fetchFile(appPageEntry());
  checkAppPage(manifest, await page.clone().text());
  const existed = await caches.has(CACHE);
  const missing = await missingFrom(caches, manifest);
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(
      missing
        .filter((file) => file.url !== APP_PAGE)
        .map(async (file) => cache.put(file.url, await fetchFile(file))),
    );
    await cache.put(APP_PAGE, page);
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

let storing: Promise<void> | null = null;

// Store the lost files again, once at a time for all page loads.
function storeAgain(): Promise<void> {
  storing ??= storeBuild()
    .catch((error: unknown) => {
      // Offline, or a newer release was deployed: the next page load tries
      // again, or that release's worker takes over.
      console.warn(
        `[sw] KoFEM build ${manifest.version} could not be stored again:`,
        error,
      );
    })
    .finally(() => {
      storing = null;
    });
  return storing;
}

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

// Not `Cache.match` on an opened cache: opening a deleted cache creates it
// again, empty.
function storedFile(target: string): Promise<Response | undefined> {
  return caches.match(target, { cacheName: CACHE });
}

// The network answers for a file missing from the cache: an asset's hashed
// name fixes its bytes, so it is this build's file, not another release's.
async function answerFile(request: Request, target: string): Promise<Response> {
  const stored = await storedFile(target);
  if (stored !== undefined) return stored;
  console.error(
    `[sw] ${target} is missing from the cache of KoFEM build ${manifest.version}; fetching it.`,
  );
  return fetch(request);
}

// The stored page runs only with the files it loads, and once a newer release
// is deployed the server has them no more. So while any file is missing the
// network answers for the page too, and the app settles which release it got
// (lib/offline.ts).
async function answerPage(
  request: Request,
  missing: PrecacheEntry[],
): Promise<Response> {
  const stored = await storedFile(APP_PAGE);
  if (stored !== undefined && missing.length === 0) return stored;
  console.error(
    `[sw] the cache of KoFEM build ${manifest.version} lacks ${missing.length} of ${manifest.files.length} files; fetching the app page.`,
  );
  let response: Response;
  try {
    response = await fetch(request);
  } catch (error) {
    // Offline: what is stored is all there is.
    if (stored !== undefined) return stored;
    throw error;
  }
  // A server error is no page to run; the stored one may still be.
  if (!response.ok && stored !== undefined) {
    console.error(
      `[sw] ${APP_PAGE} answered HTTP ${response.status}; opening the stored page of KoFEM build ${manifest.version}.`,
    );
    return stored;
  }
  return response;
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
  if (target === null) {
    if (previousBuildAsset(manifest, origin, request))
      event.respondWith(answerPrevious(request));
    return;
  }
  if (request.mode !== "navigate") {
    event.respondWith(answerFile(request, target));
    return;
  }
  const missing = missingFrom(caches, manifest);
  event.respondWith(missing.then((files) => answerPage(request, files)));
  event.waitUntil(
    Promise.all([
      // A page load is when the windows may have dropped to one.
      deleteStaleCaches(),
      missing.then((files) => (files.length > 0 ? storeAgain() : undefined)),
    ]),
  );
});

// Take over unless another window runs the app: switching a release under a
// tab with unsaved work is for the user to choose there. This worker waits,
// so it controls none of the windows.
async function activateIfAlone(): Promise<boolean> {
  const windows = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  if (windows.filter((client) => isAppWindow(client.url)).length > 1)
    return false;
  await self.skipWaiting();
  return true;
}

function replyPort(event: ExtendableMessageEvent): MessagePort {
  const [port] = event.ports;
  if (port === undefined)
    throw new Error(
      `the service worker got a "${(event.data as WorkerRequest).type}" request without a reply port`,
    );
  return port;
}

self.addEventListener("message", (event) => {
  const message = event.data as WorkerRequest;
  if (message.type === "activate") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (message.type === "activate-if-alone") {
    const port = replyPort(event);
    event.waitUntil(
      activateIfAlone().then((activated) => port.postMessage(activated)),
    );
    return;
  }
  if (message.type === "manifest") {
    replyPort(event).postMessage(manifest);
    return;
  }
  throw new Error(
    `the service worker got an unknown message: ${JSON.stringify(message)}`,
  );
});
