// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A server of the built app (dist/) on an origin of its own, for the tests of
// releases (offline.spec.ts, KOF-395): it can start serving the "next
// release" of the service worker, as a deploy would, without touching the
// suite's shared preview server. Playwright's routing does not see the
// browser's own update check of a service worker script, so the release has
// to come from a server.

import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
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
  /** Serve the same build's service worker under the version `next`. */
  deploy(next: string): void;
  close(): Promise<void>;
}

const VERSION = /version: ?"([0-9a-f]{16})"/;

export async function startReleaseServer(): Promise<ReleaseServer> {
  if (!existsSync(join(DIST, "sw.js")))
    throw new Error(`${DIST} holds no build with a service worker`);
  let worker = readFileSync(join(DIST, "sw.js"), "utf8");
  const versionOf = (code: string) => {
    const match = VERSION.exec(code);
    if (!match) throw new Error("sw.js carries no build version");
    return match[1];
  };
  versionOf(worker);

  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(
      new URL(req.url ?? "/", "http://x").pathname,
    );
    if (path === "/sw.js") {
      res.writeHead(200, {
        "Content-Type": TYPES[".js"],
        "Cache-Control": "no-cache",
      });
      res.end(worker);
      return;
    }
    let file = normalize(join(DIST, path));
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end();
      return;
    }
    if (existsSync(file) && statSync(file).isDirectory())
      file = join(file, "index.html");
    if (!existsSync(file) && path.startsWith("/app/"))
      file = join(DIST, "app/index.html");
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
    version: () => versionOf(worker),
    deploy(next) {
      worker = worker.replace(VERSION, `version: "${next}"`);
    },
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
