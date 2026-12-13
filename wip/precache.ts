// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the service worker stores and serves (KOF-395), as plain data and
// pure functions shared by the build (vite-service-worker.ts), the worker
// itself (sw.ts) and the app (lib/offline.ts).
//
// One build is one cache. Its name carries the build's version, a hash over
// every precached file's path and bytes, the engine and the Rust module
// included. A page is served from the cache of the build it belongs to and
// nothing else, so a page never pairs this build's app with another build's
// engine. Hashed asset names alone keep a file's bytes fixed; the shared
// cache key also keeps the set of files together.

/** A file of the build the service worker stores before it takes over. */
export interface PrecacheEntry {
  /** Same-origin path, e.g. "/assets/app-1a2b3c.js". */
  url: string;
  /**
   * Subresource Integrity of the file as built ("sha256-…"), checked by the
   * browser when the worker fetches it. Null only for the app page, which
   * the container rewrites at start (web/docker-entrypoint.d) and which is
   * checked by the entry script it loads instead.
   */
  integrity: string | null;
  /** Size in bytes, as built. */
  bytes: number;
}

export interface PrecacheManifest {
  /**
   * Hash over every entry's path and bytes, the worker's own source and the
   * build stamps: the cache key of this build.
   */
  version: string;
  /** Path of the app's entry script, which the app page must load. */
  entryScript: string;
  files: PrecacheEntry[];
}

/** The app page: every navigation inside the app is answered with it. */
export const APP_PAGE = "/app/";

const CACHE_PREFIX = "kofem-app-";

/** The cache holding the build `version`. */
export function cacheName(version: string): string {
  return `${CACHE_PREFIX}${version}`;
}

/** Whether `name` is a cache of some KoFEM build, this one or another. */
export function isAppCache(name: string): boolean {
  return name.startsWith(CACHE_PREFIX);
}

/** What the running worker knows when it clears other builds' caches. */
export interface CacheCleanup {
  /** Windows this build's worker controls. */
  windows: number;
  /** Whether another release is installing or waiting to take over. */
  updatePending: boolean;
}

/**
 * The caches to delete: every other build's, but only once this build's
 * worker controls at most one window and no other release is pending.
 * Another open window may still run the previous build and load its own
 * hashed chunks from that build's cache. A pending release takes over with
 * the cache it stored; its name is a hash this worker cannot tell from a
 * previous build's, so none is deleted until that release is active.
 */
export function cachesToDelete(
  names: string[],
  version: string,
  { windows, updatePending }: CacheCleanup,
): string[] {
  if (windows > 1 || updatePending) return [];
  return names.filter(
    (name) => isAppCache(name) && name !== cacheName(version),
  );
}

export interface RequestInfo {
  url: string;
  method: string;
  /** `Request.mode`: "navigate" for a page load. */
  mode: string;
}

/**
 * The cache entry that answers a request, or null when the worker leaves the
 * request to the network untouched. Only the build's own files are answered:
 * other hosts (analytics among them), other methods and the public site's
 * pages pass through as if there were no worker.
 */
export function precacheTarget(
  manifest: PrecacheManifest,
  origin: string,
  request: RequestInfo,
): string | null {
  if (request.method !== "GET") return null;
  const url = new URL(request.url);
  if (url.origin !== origin) return null;
  if (request.mode === "navigate")
    return url.pathname.startsWith(APP_PAGE) ? APP_PAGE : null;
  return manifest.files.some((file) => file.url === url.pathname)
    ? url.pathname
    : null;
}

/**
 * Whether a request is for another build's hashed asset, which a tab still
 * running that build loads (a language chunk, say). The worker answers it
 * from a previous build's cache: the hash in the name fixes the bytes, so it
 * is that build's own file, never this build's in disguise.
 */
export function previousBuildAsset(
  manifest: PrecacheManifest,
  origin: string,
  request: RequestInfo,
): boolean {
  if (request.method !== "GET" || request.mode === "navigate") return false;
  const url = new URL(request.url);
  return (
    url.origin === origin &&
    url.pathname.startsWith("/assets/") &&
    !manifest.files.some((file) => file.url === url.pathname)
  );
}

/**
 * Throws unless the app page fetched for this build loads this build's entry
 * script. The page is the one file without an integrity hash; a release
 * deployed while the worker installs would otherwise store a newer page with
 * this build's scripts.
 */
export function checkAppPage(manifest: PrecacheManifest, html: string): void {
  if (!html.includes(`src="${manifest.entryScript}"`))
    throw new Error(
      `${APP_PAGE} does not load ${manifest.entryScript}, the entry script of KoFEM build ${manifest.version}: a newer release was deployed during the update. The next update check stores that release instead.`,
    );
}

/** The files of the build that are not among the stored paths. */
export function missingFiles(
  manifest: PrecacheManifest,
  storedPaths: string[],
): PrecacheEntry[] {
  const stored = new Set(storedPaths);
  return manifest.files.filter((file) => !stored.has(file.url));
}

/** The files of the build that `storage` does not hold in its cache. */
export async function missingFrom(
  storage: CacheStorage,
  manifest: PrecacheManifest,
): Promise<PrecacheEntry[]> {
  const name = cacheName(manifest.version);
  // Opening a cache would create it.
  if (!(await storage.has(name))) return manifest.files;
  const requests = await (await storage.open(name)).keys();
  return missingFiles(
    manifest,
    requests.map((request) => new URL(request.url).pathname),
  );
}

/** Whether the window at `url` runs the app, not a page of the public site. */
export function isAppWindow(url: string): boolean {
  return new URL(url).pathname.startsWith(APP_PAGE);
}

/**
 * Messages the app sends a service worker of its site:
 *
 * - `activate`: take over now; the user asked for it.
 * - `activate-if-alone`: take over if at most one window runs the app, the
 *   one that sends this and needs no reload for it.
 * - `store`: store the files the build's cache lacks.
 * - `manifest`: reply with the build's manifest on the port sent along.
 */
export type WorkerRequest =
  | { type: "activate" }
  | { type: "activate-if-alone" }
  | { type: "store" }
  | { type: "manifest" };
