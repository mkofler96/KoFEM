// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig } from "@playwright/test";
import { termsAcceptedState } from "./tests/support/termsAccepted";

const BASE_URL = process.env.SMOKE_BASE_URL ?? "http://localhost:10000";

// Config for the production-image smoke test. It does NOT start its own server:
// CI builds the Docker image, runs the container (nginx serving the production
// bundle on :10000), and points this config at it via SMOKE_BASE_URL. The test
// then drives the full WASM pipeline against the real served artifacts — the
// thing `bun run dev` and the dist preview cannot verify.
export default defineConfig({
  testDir: "./tests",
  testMatch: ["**/production-smoke.spec.ts"],
  outputDir: "./playwright-results",
  timeout: 120_000,
  use: {
    baseURL: BASE_URL,
    storageState: termsAcceptedState(BASE_URL),
    headless: true,
  },
});
