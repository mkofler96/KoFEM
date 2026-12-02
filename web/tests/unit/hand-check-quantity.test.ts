// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hand-check note on an example's results names what it compares, "Tip
// deflection". The example file holds that name in English, as it was
// written by the example's generator; the note shows it in the app's
// language (KOF-470), and every example KoFEM publishes has it translated.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { useLocaleStore } = await import("../../src/i18n/useLocale");
const { parseAnalysisFile } = await import("../../src/lib/analysisFile");
const { handCheckQuantity } = await import("../../src/lib/handCheck");
const { tr } = await import("../../src/i18n/useLocale");
const { handCheckMessages } = await import("../../src/i18n/messages/handCheck");
const quantityIn = (quantity: string) =>
  handCheckQuantity(tr(handCheckMessages), quantity);

// The published example files: the gallery's in git, and the large ones from
// the pinned Hugging Face dataset (examples/README.md) once fetched.
const SITES = [
  "../../../examples/gallery/site",
  "../../../examples/dataset/site",
]
  .map((dir) => new URL(dir, import.meta.url).pathname)
  .filter((dir) => existsSync(dir));

const quantities = new Set(
  SITES.flatMap((dir) =>
    readdirSync(dir)
      .filter((file) => file.endsWith(".vtu"))
      .map(
        (file) =>
          parseAnalysisFile(readFileSync(`${dir}/${file}`, "utf8")).handCheck
            ?.quantity,
      )
      .filter((quantity): quantity is string => quantity !== undefined),
  ),
);

test("the gallery publishes hand checks", () => {
  expect(quantities.size).toBeGreaterThan(0);
});

describe("in German", () => {
  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));

  test("the cantilever's tip deflection reads Durchbiegung am Ende", () => {
    expect(quantityIn("Tip deflection")).toBe("Durchbiegung am Ende");
  });

  test.each([...quantities])("“%s” is translated", (quantity) => {
    expect(quantityIn(quantity)).not.toBe(quantity);
  });
});

test("an English quantity reads as written", () => {
  expect(quantityIn("Tip deflection")).toBe("Tip deflection");
});

test("a quantity no catalog holds is an error, not English in its place", () => {
  expect(() => quantityIn("Mystery quantity")).toThrow("Mystery quantity");
});
