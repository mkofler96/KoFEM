// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import {
  integrityOf,
  precacheManifest,
  type BuiltFile,
} from "../../vite-service-worker";
import {
  APP_PAGE,
  cacheName,
  cachesToDelete,
  checkAppPage,
  previousBuildAsset,
  precacheTarget,
  sameBuild,
  type PrecacheManifest,
} from "../../src/serviceWorker/precache";

// Offline use (KOF-395): what the service worker stores, under which cache
// key, and which requests it answers.

const bytes = (text: string) => new TextEncoder().encode(text);
const ENGINE = "/assets/kofem_wasm_emcc-Bf21f6uA.wasm";
const ENTRY = "/assets/app-BmXqI7BC.js";

// A small build: the page, the entry script, the engine and the Rust module.
function build(overrides: Partial<Record<string, string>> = {}): BuiltFile[] {
  const files: Record<string, string> = {
    [APP_PAGE]: `<script type="module" crossorigin src="${ENTRY}"></script>`,
    [ENTRY]: "app code",
    [ENGINE]: "engine binary",
    "/assets/kofem_wasm_bg-CzuCJKNm.wasm": "rust module",
    "/fonts/ibm-plex.css": "@font-face {}",
    ...overrides,
  };
  return Object.entries(files).map(([url, text]) => ({
    url,
    bytes: bytes(text ?? ""),
  }));
}

const STAMPS = { appVersion: "v0.7.0-abc1234", engineId: "engine-49ffe0d4" };
// The service worker's own source, part of the cache key.
const WORKER = [{ url: "sw.ts", bytes: bytes("self.addEventListener(…)") }];

describe("the cache key ties the engine and the app together", () => {
  const base = precacheManifest(build(), STAMPS, WORKER);

  test("a changed engine binary gives a new version and a new cache", () => {
    const engine = precacheManifest(
      build({ [ENGINE]: "next engine binary" }),
      STAMPS,
      WORKER,
    );
    expect(engine.version).not.toBe(base.version);
    expect(cacheName(engine.version)).not.toBe(cacheName(base.version));
  });

  test("a changed line of the app gives a new version and a new cache", () => {
    const app = precacheManifest(
      build({ [ENTRY]: "app code 2" }),
      STAMPS,
      WORKER,
    );
    expect(app.version).not.toBe(base.version);
    expect(cacheName(app.version)).not.toBe(cacheName(base.version));
  });

  test("the same build gives the same version, whatever the file order", () => {
    expect(
      precacheManifest([...build()].reverse(), STAMPS, WORKER).version,
    ).toBe(base.version);
  });

  // A release that changes only the worker must not install into, and on a
  // failed install delete, the cache the running worker serves from.
  test("a changed service worker alone gives a new version", () => {
    const worker = precacheManifest(build(), STAMPS, [
      { url: "sw.ts", bytes: bytes("self.addEventListener(…) // fixed") },
    ]);
    expect(worker.version).not.toBe(base.version);
  });

  test("a changed version stamp alone gives a new version", () => {
    const stamped = precacheManifest(
      build(),
      { ...STAMPS, appVersion: "v0.7.1-def5678" },
      WORKER,
    );
    expect(stamped.version).not.toBe(base.version);
  });

  test("activating one build deletes every other build's cache when it is the only window", () => {
    const next = precacheManifest(build({ [ENGINE]: "next" }), STAMPS, WORKER);
    const names = [
      cacheName(base.version),
      cacheName(next.version),
      "someone-else",
    ];
    expect(cachesToDelete(names, next.version, 1)).toEqual([
      cacheName(base.version),
    ]);
  });

  test("a previous build's cache stays while another window may still run it", () => {
    const next = precacheManifest(build({ [ENGINE]: "next" }), STAMPS, WORKER);
    expect(
      cachesToDelete(
        [cacheName(base.version), cacheName(next.version)],
        next.version,
        2,
      ),
    ).toEqual([]);
  });

  test("a page belongs to a build only with that build's engine", () => {
    expect(sameBuild(base, ENGINE)).toBe(true);
    expect(sameBuild(base, "/assets/kofem_wasm_emcc-Other123.wasm")).toBe(
      false,
    );
  });
});

describe("the precache manifest", () => {
  const manifest = precacheManifest(build(), STAMPS, WORKER);

  test("names the engine, the entry script and the build stamps", () => {
    expect(manifest.engineUrl).toBe(ENGINE);
    expect(manifest.entryScript).toBe(ENTRY);
    expect(manifest.appVersion).toBe(STAMPS.appVersion);
    expect(manifest.engineId).toBe(STAMPS.engineId);
  });

  test("stores every file with its integrity, except the rewritten page", () => {
    for (const file of manifest.files)
      expect(file.integrity).toBe(
        file.url === APP_PAGE ? null : integrityOf(bytes(fileText(file.url))),
      );
  });

  test("refuses a build without exactly one engine binary", () => {
    const files = build().filter((file) => file.url !== ENGINE);
    expect(() => precacheManifest(files, STAMPS, WORKER)).toThrow(
      "the app build has 0 engine binaries",
    );
  });

  test("refuses a file listed twice", () => {
    expect(() =>
      precacheManifest([...build(), ...build().slice(1, 2)], STAMPS, WORKER),
    ).toThrow(`${ENTRY} is in the precache twice`);
  });
});

function fileText(url: string): string {
  const file = build().find((entry) => entry.url === url);
  if (!file) throw new Error(`no file ${url}`);
  return new TextDecoder().decode(file.bytes);
}

describe("the requests the service worker answers", () => {
  const manifest: PrecacheManifest = precacheManifest(build(), STAMPS, WORKER);
  const origin = "https://kofem.org";
  const target = (url: string, mode = "cors", method = "GET") =>
    precacheTarget(manifest, origin, { url, mode, method });

  test("every page of the app, deep links and examples included", () => {
    expect(target(`${origin}/app/`, "navigate")).toBe(APP_PAGE);
    expect(target(`${origin}/app/?example=axial-bar`, "navigate")).toBe(
      APP_PAGE,
    );
  });

  test("the build's own files", () => {
    expect(target(`${origin}${ENGINE}`)).toBe(ENGINE);
    expect(target(`${origin}/fonts/ibm-plex.css`)).toBe("/fonts/ibm-plex.css");
  });

  test("not the public site's pages", () => {
    expect(target(`${origin}/`, "navigate")).toBeNull();
    expect(target(`${origin}/examples/axial-bar/`, "navigate")).toBeNull();
    expect(target(`${origin}/theory/`, "navigate")).toBeNull();
  });

  test("not another build's files from this build's cache", () => {
    expect(target(`${origin}/assets/app-Previous1.js`)).toBeNull();
  });

  // A tab still running the previous build loads its own hashed chunks (a
  // language, say) from that build's cache; a hashed name fixes the bytes.
  test("another build's hashed assets are looked up in the previous caches", () => {
    const previous = (url: string, mode = "cors", method = "GET") =>
      previousBuildAsset(manifest, origin, { url, mode, method });
    expect(previous(`${origin}/assets/de-Previous1.js`)).toBe(true);
    expect(previous(`${origin}${ENTRY}`)).toBe(false);
    expect(previous(`${origin}/fonts/other.woff2`)).toBe(false);
    expect(previous(`${origin}/assets/de-Previous1.js`, "cors", "POST")).toBe(
      false,
    );
    expect(previous("https://www.googletagmanager.com/assets/x.js")).toBe(
      false,
    );
  });

  test("never analytics, nor any other host, nor anything but a GET", () => {
    expect(
      target("https://www.googletagmanager.com/gtag/js?id=G-X", "no-cors"),
    ).toBeNull();
    expect(
      target(
        "https://region1.google-analytics.com/g/collect?v=2",
        "no-cors",
        "POST",
      ),
    ).toBeNull();
    expect(target(`${origin}${ENTRY}`, "cors", "POST")).toBeNull();
  });
});

describe("the app page an update stores", () => {
  const manifest = precacheManifest(build(), STAMPS, WORKER);

  test("passes when it loads this build's entry script", () => {
    expect(() =>
      checkAppPage(
        manifest,
        `<meta name="kofem-channel" content="dev"><script type="module" src="${ENTRY}"></script>`,
      ),
    ).not.toThrow();
  });

  test("is refused when a newer release was deployed meanwhile", () => {
    expect(() =>
      checkAppPage(
        manifest,
        `<script type="module" src="/assets/app-Newer123.js"></script>`,
      ),
    ).toThrow(`does not load ${ENTRY}`);
  });
});
