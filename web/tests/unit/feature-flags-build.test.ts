// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Feature flags are built into development builds and builds made with
// VITE_FEATURE_FLAGS=on (the :dev image) only (KOF-642). A production build
// leaves them out, and with them the netgen-rs mesher's module.

import { expect, test } from "bun:test";
import { featureFlagsBuilt, flagOnlyFiles } from "../../vite-feature-flags";

test("a development build has feature flags", () => {
  expect(featureFlagsBuilt({ mode: "development", value: undefined })).toBe(
    true,
  );
});

test("a build made with VITE_FEATURE_FLAGS=on has feature flags", () => {
  expect(featureFlagsBuilt({ mode: "production", value: "on" })).toBe(true);
});

test("a production build has none", () => {
  expect(featureFlagsBuilt({ mode: "production", value: undefined })).toBe(
    false,
  );
  expect(featureFlagsBuilt({ mode: "production", value: "" })).toBe(false);
});

test("an unknown VITE_FEATURE_FLAGS value stops the build", () => {
  expect(() =>
    featureFlagsBuilt({ mode: "production", value: "true" }),
  ).toThrow(/VITE_FEATURE_FLAGS/);
});

test("the netgen-rs module and its loader are files only a flag reaches", () => {
  expect(
    flagOnlyFiles([
      "assets/app-DHRrrH9I.js",
      "assets/kofem_netgen_wasm-DZ13ZXOo.js",
      "assets/kofem_netgen_wasm_bg-BOpmuHFy.wasm",
      "assets/kofem_wasm_bg-abc.wasm",
    ]),
  ).toEqual([
    "assets/kofem_netgen_wasm-DZ13ZXOo.js",
    "assets/kofem_netgen_wasm_bg-BOpmuHFy.wasm",
  ]);
});
