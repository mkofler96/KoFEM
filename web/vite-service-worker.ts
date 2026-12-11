// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Offline use and installation of the solver app (KOF-395): writes /sw.js
// with this build's precache manifest, and the web app manifest and icons.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { build, type PluginOption, type ResolvedConfig } from "vite";
import {
  APP_PAGE,
  type PrecacheEntry,
  type PrecacheManifest,
} from "./src/serviceWorker/precache";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Where the service worker is served; its scope is the whole site. */
export const SERVICE_WORKER_URL = "/sw.js";
export const WEB_MANIFEST_URL = "/app/manifest.webmanifest";

// The public files the app page and the start screen load, by their path
// under public/. Each must exist: a missing one fails the build.
const PUBLIC_FILES = [
  "favicon.ico",
  "favicon-32x32.png",
  "apple-touch-icon.png",
  "kofem_logo.svg",
  "samples/wall-bracket.step",
  "samples/wall-bracket.png",
  "examples/start-panel.json",
];
// Every font: the app's stylesheets and the analysis report's (lib/report).
const PUBLIC_DIRS = ["fonts"];

// The service worker's source, hashed into the build's version.
const WORKER_SOURCES = [
  "src/serviceWorker/sw.ts",
  "src/serviceWorker/precache.ts",
];

// The netgen-rs mesher (KOF-612), a 27 MB module that only the dev-only
// feature flag loads: an offline install leaves it out, so no one downloads it
// who never turns the flag on. Its loader goes with it.
const NOT_PRECACHED_ASSET =
  /^\/assets\/kofem_netgen_wasm(_bg)?-[^/]+\.(js|wasm)$/;

/** Whether an offline install stores the built asset at `url`. */
export function isPrecachedAsset(url: string): boolean {
  return !url.endsWith(".map") && !NOT_PRECACHED_ASSET.test(url);
}

/** A file the build stores for offline use, with its bytes. */
export interface BuiltFile {
  url: string;
  bytes: Uint8Array;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes);

/** Subresource Integrity of `bytes`. */
export const integrityOf = (bytes: Uint8Array) =>
  `sha256-${sha256(bytes).digest("base64")}`;

/**
 * The build's version: a hash over every file's path and bytes. Any change to
 * any file, the engine binary or one line of the app, gives a new version and
 * so a new cache.
 */
export function precacheVersion(files: BuiltFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => (a.url < b.url ? -1 : 1)))
    hash.update(`${file.url}\0${sha256(file.bytes).digest("hex")}\n`);
  return hash.digest("hex").slice(0, 16);
}

/** The entry script the app page loads. */
function entryScriptOf(files: BuiltFile[]): string {
  const page = files.find((file) => file.url === APP_PAGE);
  if (!page) throw new Error(`the app build has no page ${APP_PAGE}`);
  const html = new TextDecoder().decode(page.bytes);
  const scripts = [
    ...html.matchAll(/<script type="module"[^>]*\ssrc="(\/assets\/[^"]+)"/g),
  ].map((match) => match[1]);
  if (scripts.length !== 1)
    throw new Error(
      `${APP_PAGE} loads ${scripts.length} module scripts from /assets/, expected one entry script`,
    );
  return scripts[0];
}

/** The precache manifest of a build made of `files`. */
export function precacheManifest(
  files: BuiltFile[],
  workerSources: BuiltFile[],
): PrecacheManifest {
  const urls = new Set<string>();
  for (const file of files) {
    if (urls.has(file.url))
      throw new Error(`${file.url} is in the precache twice`);
    urls.add(file.url);
  }
  const entries: PrecacheEntry[] = files.map((file) => ({
    url: file.url,
    integrity: file.url === APP_PAGE ? null : integrityOf(file.bytes),
    bytes: file.bytes.byteLength,
  }));
  return {
    // The worker is part of the key: a release that changes only the worker
    // gets a cache of its own, so a failed install of it never touches the
    // cache the running worker serves from.
    version: precacheVersion([
      ...files,
      ...workerSources.map((file) => ({
        url: `worker:${file.url}`,
        bytes: file.bytes,
      })),
    ]),
    entryScript: entryScriptOf(files),
    files: entries,
  };
}

// ── Manifest and icons ──────────────────────────────────────────────────────

// The app shell's background (app/index.html) and its top bar.
const BACKGROUND = "#f4f5f7";
const THEME = "#ffffff";

/** The logo, `size` px square, centred at `scale` of the size on `background`. */
function icon(size: number, scale: number, background: string | null): Buffer {
  const logo = readFileSync(here("./public/kofem_logo.svg"), "utf8")
    .replace(/<\?xml[^>]*\?>/, "")
    .replace(/<!DOCTYPE[^>]*>/, "");
  const inner = (1 - scale) / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1 1">` +
    (background ? `<rect width="1" height="1" fill="${background}"/>` : "") +
    logo.replace(/<svg\b[^>]*?\swidth="[^"]*"\s+height="[^"]*"/, (open) =>
      open
        .replace(/\swidth="[^"]*"/, ` x="${inner}" width="${scale}"`)
        .replace(/\sheight="[^"]*"/, ` y="${inner}" height="${scale}"`),
    ) +
    "</svg>";
  return new Resvg(svg, { fitTo: { mode: "width", value: size } })
    .render()
    .asPng();
}

/**
 * The web app manifest and its icons, by their URL. Members as in the Web
 * App Manifest (W3C, https://www.w3.org/TR/appmanifest/); Chrome installs an
 * app whose manifest has a name, a start URL, a standalone display and 192
 * and 512 px icons (https://web.dev/articles/install-criteria). A maskable
 * icon keeps its content in the safe zone of the spec's icon masks
 * (https://www.w3.org/TR/appmanifest/#icon-masks).
 */
export function appIdentityFiles(): BuiltFile[] {
  const icons = [
    { src: "/app/icons/icon-192.png", sizes: "192x192", purpose: "any" },
    { src: "/app/icons/icon-512.png", sizes: "512x512", purpose: "any" },
    {
      src: "/app/icons/icon-maskable-512.png",
      sizes: "512x512",
      purpose: "maskable",
    },
  ];
  const manifest = {
    id: APP_PAGE,
    name: "KoFEM Solver",
    short_name: "KoFEM",
    description:
      "Finite-element analysis in the browser: import a STEP file, mesh, solve. Works offline once loaded.",
    start_url: APP_PAGE,
    scope: APP_PAGE,
    display: "standalone",
    background_color: BACKGROUND,
    theme_color: THEME,
    icons: icons.map((entry) => ({ ...entry, type: "image/png" })),
  };
  return [
    {
      url: WEB_MANIFEST_URL,
      bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    },
    { url: icons[0].src, bytes: icon(192, 0.84, null) },
    { url: icons[1].src, bytes: icon(512, 0.84, null) },
    { url: icons[2].src, bytes: icon(512, 0.6, BACKGROUND) },
  ];
}

// ── The plugin ──────────────────────────────────────────────────────────────

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true })
    .map((entry) => join(dir, String(entry)))
    .filter((file) => statSync(file).isFile());
}

const toUrl = (root: string, file: string) =>
  `/${relative(root, file).split(sep).join("/")}`;

export interface ServiceWorkerOptions {
  /** The start screen's example figures: URL path → file on disk. */
  startScreenFiles: () => Map<string, string>;
}

export function serviceWorker(options: ServiceWorkerOptions): PluginOption {
  let config: ResolvedConfig;
  return {
    name: "kofem-service-worker",
    config: (_, { command }) => ({
      define: {
        __KOFEM_SERVICE_WORKER__: JSON.stringify(
          command === "build" ? SERVICE_WORKER_URL : null,
        ),
      },
    }),
    configResolved(resolved) {
      config = resolved;
    },
    // The dev server has no service worker, but serves the manifest and its
    // icons, so the app page links to them in dev as in production.
    configureServer(server) {
      const files = new Map(
        appIdentityFiles().map((file) => [file.url, file.bytes]),
      );
      server.middlewares.use((req, res, next) => {
        const bytes = files.get((req.url ?? "").split("?")[0]);
        if (!bytes) {
          next();
          return;
        }
        res.setHeader(
          "Content-Type",
          req.url?.endsWith(".png") ? "image/png" : "application/manifest+json",
        );
        res.end(bytes);
      });
    },
    async writeBundle() {
      const outDir = config.build.outDir;
      const built: BuiltFile[] = [];
      const page = join(outDir, "app/index.html");
      built.push({ url: APP_PAGE, bytes: readFileSync(page) });
      for (const file of filesUnder(join(outDir, "assets"))) {
        const url = toUrl(outDir, file);
        if (isPrecachedAsset(url))
          built.push({ url, bytes: readFileSync(file) });
      }

      const publicDir = config.publicDir;
      const publicFiles = [
        ...PUBLIC_FILES.map((path) => join(publicDir, path)),
        ...PUBLIC_DIRS.flatMap((dir) =>
          filesUnder(join(publicDir, dir)).filter(
            (file) => !file.endsWith(".md"),
          ),
        ),
      ];
      for (const file of publicFiles) {
        if (!existsSync(file))
          throw new Error(`${file}, which the app loads, is missing`);
        built.push({ url: toUrl(publicDir, file), bytes: readFileSync(file) });
      }
      for (const [url, file] of options.startScreenFiles())
        built.push({ url, bytes: readFileSync(file) });

      for (const file of appIdentityFiles()) {
        const target = join(outDir, file.url);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.bytes);
        built.push(file);
      }

      const workerSources = WORKER_SOURCES.map((path) => ({
        url: path,
        bytes: readFileSync(here(`./${path}`)),
      }));
      const manifest = precacheManifest(built, workerSources);
      const result = await build({
        configFile: false,
        logLevel: "warn",
        publicDir: false,
        define: { __KOFEM_PRECACHE__: JSON.stringify(manifest) },
        build: {
          write: false,
          minify: config.build.minify,
          emptyOutDir: false,
          lib: {
            entry: here("./src/serviceWorker/sw.ts"),
            formats: ["iife"],
            name: "kofemServiceWorker",
            fileName: () => "sw.js",
          },
        },
      });
      const outputs = Array.isArray(result) ? result : [result];
      const chunks = outputs.flatMap((output) =>
        "output" in output ? output.output : [],
      );
      const worker = chunks.find((chunk) => chunk.fileName === "sw.js");
      if (!worker || worker.type !== "chunk")
        throw new Error("the service worker build emitted no sw.js");
      writeFileSync(join(outDir, SERVICE_WORKER_URL), worker.code);

      const megabytes = (bytes: number) => (bytes / 1e6).toFixed(1);
      const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);
      config.logger.info(
        `[kofem-service-worker] build ${manifest.version}: ${manifest.files.length} files, ${megabytes(total)} MB precached`,
      );
    },
  };
}
