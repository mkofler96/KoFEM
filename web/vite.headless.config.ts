// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The build of src/headless/main.ts: one program with its worker and both
// WebAssembly modules beside it, run by Bun. It goes into the app's own build,
// so a host that takes that folder has both.

import { defineConfig, loadEnv, type UserConfig } from "vite";
import { fileURLToPath } from "node:url";
import { localeChunks } from "./vite-locales";
import { programBuild } from "./vite-program";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }): UserConfig => {
  const { define, worker } = programBuild(
    mode,
    loadEnv(mode, process.cwd(), ""),
  );
  return {
    // The files are found next to each other, wherever the folder is.
    base: "./",
    publicDir: false,
    define,
    plugins: [localeChunks()],
    worker,
    build: {
      target: "esnext",
      outDir: at("./dist/headless"),
      emptyOutDir: true,
      modulePreload: false,
      // Read from disk: nothing is saved by packing it tighter.
      reportCompressedSize: false,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: at("./src/headless/main.ts"),
        // Bun has them; Vite would replace them with nothing, as for a page.
        external: /^node:/,
        output: { entryFileNames: "kofem.js" },
      },
    },
  };
});
