// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { test, expect } from "@playwright/test";
import fs from "fs";
import { fileURLToPath } from "url";

// Build-time smoke test for the production bundle (run from the Docker builder
// stage via playwright.docker.config.ts, which serves `vite preview` over the
// already-built dist/). It guards the class of regression where fingerprinted
// assets — in particular the WASM binary referenced by the emcc loader — fail
// to resolve in a production build even though `bun run dev` works.

const STEP_FILE = fileURLToPath(
  new URL("./fixtures/tube.stp", import.meta.url),
);

test("production bundle boots and runs the WASM pipeline end-to-end", async ({
  page,
}) => {
  // Any 4xx/5xx or transport failure on a fingerprinted asset (JS chunk, CSS,
  // worker, or the .wasm binary) means the build is mis-wired — fail loudly.
  const badRequests: string[] = [];
  page.on("response", (r) => {
    if (r.status() >= 400 && r.url().includes("/assets/"))
      badRequests.push(`HTTP ${r.status()} ${r.url()}`);
  });
  page.on("requestfailed", (r) => {
    if (r.url().includes("/assets/"))
      badRequests.push(`FAILED ${r.failure()?.errorText} ${r.url()}`);
  });

  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => !!(window as Window & { __kofem?: unknown }).__kofem,
  );

  // Drive the real pipeline in the worker: STEP bytes → OCCT tessellation →
  // Netgen volume mesh. Reaching non-empty mesh output proves the .wasm binary
  // was fetched, instantiated, and executed in the production build.
  const stepBytes = Array.from(fs.readFileSync(STEP_FILE));
  const result = (await page.evaluate(async (bytes) => {
    const k = (
      window as Window & {
        __kofem: { sendToWorker: (t: string, p: unknown) => Promise<unknown> };
      }
    ).__kofem;
    await k.sendToWorker("parse_step", { bytes: new Uint8Array(bytes) });
    return k.sendToWorker("test_generate_fem_mesh", {});
  }, stepBytes)) as { nodes: number; elements: number; durationMs: number };

  expect(result.nodes).toBeGreaterThan(0);
  expect(result.elements).toBeGreaterThan(0);
  expect(
    badRequests,
    `Failed asset requests:\n${badRequests.join("\n")}`,
  ).toEqual([]);
});

// nginx answers an unknown address with a real 404 and the "Page not found"
// page. Serving the landing page with a 200 instead makes search engines index
// every mistyped or stale address as a duplicate of the homepage.
test("unknown addresses return 404 with the Page not found page", async ({
  request,
}) => {
  for (const path of [
    "/this-page-does-not-exist",
    "/theory/no-such-article/",
  ]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(404);
    const html = await res.text();
    expect(html, path).toContain("<h1>Page not found</h1>");
    expect(html, path).toContain('<meta name="robots" content="noindex" />');
  }
  for (const path of ["/", "/examples/", "/theory/", "/privacy/", "/app/"]) {
    expect((await request.get(path)).status(), path).toBe(200);
  }
});

// The production image is built without feature flags (KOF-642): Settings
// offers none, even to a browser that stored one on the dev site, and the
// netgen-rs mesher only a flag loads is not in the build.
test("the production build offers no feature flags, even with one stored", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("kofem.featureFlags", JSON.stringify(["netgenRs"])),
  );
  await page.goto("/app/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Settings" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.getByRole("group", { name: "Feature flags" })).toHaveCount(
    0,
  );
});
