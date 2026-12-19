// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which builds contain the feature flags (KOF-612, KOF-642). Development builds
// (the dev server, `build:dev`, the e2e tests) and builds made with
// VITE_FEATURE_FLAGS=on (the :dev image CI publishes from `develop`) contain
// them; there, src/lib/featureFlags.ts still offers them only on the dev
// channel or in development mode. Every other build, the production image
// above all, leaves them out: `__KOFEM_FEATURE_FLAGS__` is false, so the code
// only a flag reaches, the netgen-rs mesher and its 28 MB module, is not
// bundled at all. The plugin fails such a build if any of it is.

import type { Plugin } from "vite";

export function featureFlagsBuilt(build: {
  mode: string;
  value: string | undefined;
}): boolean {
  if (build.value === "on") return true;
  if (build.value === undefined || build.value === "")
    return build.mode === "development";
  throw new Error(
    `VITE_FEATURE_FLAGS must be "on" or unset, got "${build.value}".`,
  );
}

// The netgen-rs mesher's module and its loader (crates/kofem-netgen-wasm).
const FLAG_ONLY_FILE = /(^|\/)kofem_netgen_wasm(_bg)?-[^/]+\.(js|wasm)$/;

// The import of that module (src/lib/netgenRs.ts). Vite emits a module's WASM
// file as soon as it reads the module, even where the code that imports it is
// dropped, so a build without flags must not read it at all: it resolves the
// import to a module that refuses.
const FLAG_ONLY_MODULE = /(^|\/)kofem_netgen_wasm\.js$/;
const ABSENT_MODULE = "\0kofem-feature-flags:netgen-rs";

/** The files of a build that only a feature flag loads. */
export function flagOnlyFiles(fileNames: readonly string[]): string[] {
  return fileNames.filter((name) => FLAG_ONLY_FILE.test(name));
}

/**
 * The define that tells the app whether it has feature flags, for Vite's
 * `define` (it reaches the workers as well).
 */
export function featureFlagsDefine(built: boolean): Record<string, string> {
  return { __KOFEM_FEATURE_FLAGS__: JSON.stringify(built) };
}

/**
 * In a build without feature flags: resolves the flag-only module to one that
 * refuses, and fails the build if anything only a flag loads is bundled all
 * the same. It goes in the app's plugins and the workers' too, since the
 * mesher is reached from the solver worker.
 */
export function featureFlagsGuard(built: boolean): Plugin {
  return {
    name: "kofem-feature-flags",
    enforce: "pre",
    resolveId(source) {
      if (built || !FLAG_ONLY_MODULE.test(source)) return null;
      return ABSENT_MODULE;
    },
    load(id) {
      if (id !== ABSENT_MODULE) return null;
      return [
        "export default function init() {",
        '  throw new Error("This build has no feature flags, so it has no netgen-rs.");',
        "}",
      ].join("\n");
    },
    generateBundle(_options, bundle) {
      if (built) return;
      const leaked = flagOnlyFiles(Object.keys(bundle));
      if (leaked.length > 0)
        this.error(
          `This build has no feature flags, but bundles what only a flag loads: ${leaked.join(", ")}`,
        );
    },
  };
}
