// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A server of the built app (dist/) on an origin of its own, for the tests of
// releases (offline.spec.ts, KOF-395): it can start serving the "next
// release" of the service worker, as a deploy would, without touching the
// suite's shared preview server. Playwright's routing does not see the
// browser's own update check of a service worker script, so the release has
// to come from a server.

import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import type { AddressInfo } from "node:net";

const DIST = join(import.meta.dirname, "../../dist");

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".step": "application/octet-stream",
};

export interface ReleaseServer {
  origin: string;
  /** The build version compiled into the served service worker. */
  version(): string;
  /**
   * Replace the served release by one of version `next` whose scripts all
   * have new names, the entry script included, as a change to the app gives.
   * The scripts of the release before are gone from the server.
   */
  deploy(next: string): void;
  close(): Promise<void>;
}

const VERSION = /version: ?"([0-9a-f]{16})"/;
const SCRIPT_NAME = /[\w.~-]+\.js\b/g;

const integrityOf = (bytes: string | Buffer) =>
  `sha256-${createHash("sha256").update(bytes).digest("base64")}`;

/** What a release serves in place of the files in dist/. */
interface Release {
  worker: string;
  /** The app page and every script, by URL path. */
  text: Map<string, string>;
}

const APP_PAGE = "/app/";

// The build in dist/, as release `version`: each script's name carries the
// version, and every mention of a script follows.
function releaseOf(version: string | null): Release {
  const read = (path: string) => readFileSync(join(DIST, path), "utf8");
  const scripts = readdirSync(join(DIST, "assets")).filter((name) =>
    name.endsWith(".js"),
  );
  const renamed = new Map(
    scripts.map((name) => [
      name,
      version === null ? name : name.replace(/\.js$/, `-${version}.js`),
    ]),
  );
  const rename = (text: string) =>
    text.replace(SCRIPT_NAME, (name) => renamed.get(name) ?? name);

  let worker = rename(read("sw.js"));
  if (version !== null)
    worker = worker.replace(VERSION, `version: "${version}"`);
  const text = new Map([[APP_PAGE, rename(read("app/index.html"))]]);
  for (const [name, next] of renamed) {
    const built = read(`assets/${name}`);
    const code = rename(built);
    text.set(`/assets/${next}`, code);
    worker = worker.replaceAll(integrityOf(built), integrityOf(code));
  }
  return { worker, text };
}

export async function startReleaseServer(): Promise<ReleaseServer> {
  if (!existsSync(join(DIST, "sw.js")))
    throw new Error(`${DIST} holds no build with a service worker`);
  let release = releaseOf(null);
  const versionOf = (code: string) => {
    const match = VERSION.exec(code);
    if (!match) throw new Error("sw.js carries no build version");
    return match[1];
  };
  versionOf(release.worker);

  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(
      new URL(req.url ?? "/", "http://x").pathname,
    );
    if (path === "/sw.js") {
      res.writeHead(200, {
        "Content-Type": TYPES[".js"],
        "Cache-Control": "no-cache",
      });
      res.end(release.worker);
      return;
    }
    const text = release.text.get(
      path.startsWith(APP_PAGE) && extname(path) === "" ? APP_PAGE : path,
    );
    if (text !== undefined) {
      res.writeHead(200, {
        "Content-Type": TYPES[extname(path) || ".html"],
      });
      res.end(text);
      return;
    }
    // A script of another release: a deploy replaces the files.
    if (path.startsWith("/assets/") && path.endsWith(".js")) {
      res.writeHead(404).end();
      return;
    }
    let file = normalize(join(DIST, path));
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory())
      file = join(file, "index.html");
    if (!existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    });
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://localhost:${port}`,
    version: () => versionOf(release.worker),
    deploy(next) {
      release = releaseOf(next);
    },
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
