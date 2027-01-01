// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An import the engine crashes in does not hand the crashed engine on
// (KOF-669): what follows, the next import and its mesh, runs in a fresh one.

import { statSync } from "node:fs";
import type { Page } from "@playwright/test";
import { test, expect } from "./coverage";
import { fixturePath, gotoApp, startEmptyAnalysis } from "./fixtures/app";

const CRASHING = fixturePath("cone_tip_bore.step");

// Put before the solver worker's script: reading the file of `size` bytes, the
// engine traps in the middle of its C++ call, at the first thing it asks of
// the browser.
const trapOnFileOf = (size: number) => `
  let crashing = false;
  addEventListener("message", ({ data }) => {
    crashing = data.type === "parse_step" && data.payload.bytes.length === ${size};
  });
  const { instantiate } = WebAssembly;
  WebAssembly.instantiate = (source, imports) => {
    const trapping = (value) => (...args) => {
      if (crashing) throw new WebAssembly.RuntimeError("unreachable");
      return value(...args);
    };
    for (const functions of Object.values(imports ?? {}))
      for (const [name, value] of Object.entries(functions))
        if (typeof value === "function") functions[name] = trapping(value);
    return instantiate(source, imports);
  };
`;

const importFile = (page: Page, file: string) =>
  page.locator('input[type="file"][accept=".stp,.step"]').setInputFiles(file);

test("the import after a crashed one runs in a fresh engine", async ({
  page,
}) => {
  let engines = 0;
  await page.route(/solver\.worker.*\.js/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: trapOnFileOf(statSync(CRASHING).size) + (await response.text()),
    });
    engines += 1;
  });
  await gotoApp(page);
  await startEmptyAnalysis(page);
  await expect.poll(() => engines).toBeGreaterThan(0);

  const before = engines;
  await importFile(page, CRASHING);
  await expect(page.getByTestId("step-error")).toBeVisible();
  await expect.poll(() => engines).toBe(before + 1);

  await importFile(page, fixturePath("eccentric_tube.step"));
  await expect(page.getByTestId("mesh-generate")).toBeEnabled();
  await expect(page.getByTestId("step-error")).toHaveCount(0);
});
