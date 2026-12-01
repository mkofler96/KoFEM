// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import {
  integrityOf,
  precacheManifest,
  precacheVersion,
  type BuiltFile,
} from "../../vite-service-worker";
import {
  APP_PAGE,
  cacheName,
  checkAppPage,
  precacheTarget,
  sameBuild,
  staleCaches,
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

describe("the cache key ties the engine and the app together", () => {
  const base = precacheManifest(build(), STAMPS);

  test("a changed engine binary gives a new version and a new cache", () => {
    const engine = precacheManifest(
      build({ [ENGINE]: "next engine binary" }),
      STAMPS,
    );
    expect(engine.version).not.toBe(base.version);
    expect(cacheName(engine.version)).not.toBe(cacheName(base.version));
  });

  test("a changed line of the app gives a new version and a new cache", () => {
    const app = precacheManifest(build({ [ENTRY]: "app code 2" }), STAMPS);
    expect(app.version).not.toBe(base.version);
    expect(cacheName(app.version)).not.toBe(cacheName(base.version));
  });

  test("the same files give the same version, whatever their order", () => {
    expect(precacheVersion([...build()].reverse())).toBe(base.version);
  });

  test("activating one build deletes every other build's cache, and only those", () => {
    const next = precacheManifest(build({ [ENGINE]: "next" }), STAMPS);
    expect(
      staleCaches(
        [cacheName(base.version), cacheName(next.version), "someone-else"],
        next.version,
      ),
    ).toEqual([cacheName(base.version)]);
  });

  test("a page belongs to a build only with that build's engine", () => {
    expect(sameBuild(base, ENGINE)).toBe(true);
    expect(sameBuild(base, "/assets/kofem_wasm_emcc-Other123.wasm")).toBe(
      false,
    );
  });
});

describe("the precache manifest", () => {
  const manifest = precacheManifest(build(), STAMPS);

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
    expect(() => precacheManifest(files, STAMPS)).toThrow(
      "the app build has 0 engine binaries",
    );
  });

  test("refuses a file listed twice", () => {
    expect(() =>
      precacheManifest([...build(), ...build().slice(1, 2)], STAMPS),
    ).toThrow(`${ENTRY} is in the precache twice`);
  });
});

function fileText(url: string): string {
  const file = build().find((entry) => entry.url === url);
  if (!file) throw new Error(`no file ${url}`);
  return new TextDecoder().decode(file.bytes);
}

describe("the requests the service worker answers", () => {
  const manifest: PrecacheManifest = precacheManifest(build(), STAMPS);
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

  test("not another build's files", () => {
    expect(target(`${origin}/assets/app-Previous1.js`)).toBeNull();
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
  const manifest = precacheManifest(build(), STAMPS);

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
