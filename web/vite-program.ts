// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// How KoFEM's own code is built, for the site (vite.config.ts) and for the
// command without a window (vite.headless.config.ts), which has no pages and so
// needs nothing the site's are made from.

import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PluginOption, UserConfig } from "vite";
import istanbul from "vite-plugin-istanbul";
import { featureFlagsBuilt, featureFlagsGuard } from "./vite-feature-flags";
import { localeChunks } from "./vite-locales";

// Uncompressed size of the engine binary, compiled into the adapter
// (src/wasm/pkg/kofem_wasm.js) as the total its download progress counts
// toward: the wasm is served gzipped, so Content-Length (when sent at all)
// counts compressed bytes while the stream yields decompressed ones.
function engineBytes(): number {
  const engine = fileURLToPath(
    new URL("./src/wasm/pkg/kofem_wasm_emcc.wasm", import.meta.url),
  );
  if (!existsSync(engine))
    throw new Error(
      `${engine} is missing — install the engine with scripts/fetch-wasm-engine.sh (the bun pre-hooks run it) or build it with scripts/build-wasm.sh.`,
    );
  return statSync(engine).size;
}

// COVERAGE=1 instruments all src/ modules with Istanbul counters so Playwright
// can collect runtime coverage (see tests/coverage.ts).  Off by default: the
// instrumented bundle is bigger and slower.
export const coveragePlugins: PluginOption[] = process.env.COVERAGE
  ? [
      istanbul({
        include: "src/*",
        extension: [".ts", ".tsx"],
        exclude: ["node_modules", "src/wasm/pkg/**"],
        forceBuildInstrument: true,
      }),
    ]
  : [];

// The messages in a worker's file of their own. A language's chunk imports
// them, and left in the worker's entry it would import the entry: WebKit
// then runs the entry a second time, with a second set of messages, and the
// first request fails in every language but English.
const messagesApart = (id: string): string | undefined =>
  /\/src\/i18n\/(?!locales\/)[^?]*$/.test(id) ? "messages" : undefined;

/** The constants compiled in and the workers, for `mode` and its environment. */
export function programBuild(mode: string, env: Record<string, string>) {
  const flagsBuilt = featureFlagsBuilt({
    mode,
    value: env.VITE_FEATURE_FLAGS,
  });
  return {
    flagsBuilt,
    define: { __KOFEM_ENGINE_BYTES__: JSON.stringify(engineBytes()) },
    worker: {
      format: "es",
      plugins: () => [
        localeChunks(),
        featureFlagsGuard(flagsBuilt),
        ...coveragePlugins,
      ],
      rollupOptions: { output: { manualChunks: messagesApart } },
    } satisfies UserConfig["worker"],
  };
}
