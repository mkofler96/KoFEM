// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hand-check note on an example's results names what it compares, "Tip
// deflection", in the app's language (KOF-470). The example file names the
// catalog entry by a stable key, `quantityKey` (KOF-555); a file written
// before the key holds only the English text, which still finds its entry.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { useLocaleStore } = await import("../../src/i18n/useLocale");
const { parseAnalysisFile } = await import("../../src/lib/analysisFile");
const { handCheckQuantity, parseHandCheck } =
  await import("../../src/lib/handCheck");
const { handCheckMessages } = await import("../../src/i18n/messages/handCheck");
const { inLocale } = await import("../../src/i18n/messages");

// The published example files: the gallery's in git, and the large ones from
// the pinned Hugging Face dataset (examples/README.md) once fetched.
const SITES = [
  "../../../examples/gallery/site",
  "../../../examples/dataset/site",
]
  .map((dir) => new URL(dir, import.meta.url).pathname)
  .filter((dir) => existsSync(dir));

const published = SITES.flatMap((dir) =>
  readdirSync(dir)
    .filter((file) => file.endsWith(".vtu"))
    .flatMap((file) => {
      const check = parseAnalysisFile(
        readFileSync(`${dir}/${file}`, "utf8"),
      ).handCheck;
      return check ? [{ file, check }] : [];
    }),
);

// The released tie-patch-test.vtu as it was before KOF-555: no quantityKey.
const beforeKey = parseAnalysisFile(
  readFileSync(
    new URL(
      "../fixtures/examples-before-quantity-key/tie-patch-test.vtu",
      import.meta.url,
    ),
    "utf8",
  ),
).handCheck;

const english: Record<string, string> = inLocale(handCheckMessages, "en");
const catalogKeys = Object.keys(english);

test("the gallery publishes hand checks", () => {
  expect(published.length).toBeGreaterThan(0);
});

describe("every published example names its quantity by key", () => {
  test.each(published.map(({ file, check }) => [file, check]))(
    "%s",
    (_file, check) => {
      expect(catalogKeys).toContain(check.quantityKey as string);
      // The legacy English text stays, the catalog's English for that key,
      // so the release before the key still finds the entry by it.
      expect(check.quantity).toBe(english[check.quantityKey as string]);
    },
  );
});

describe("in German", () => {
  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));

  test("the cantilever's tip deflection reads Durchbiegung am Ende", () => {
    expect(
      handCheckQuantity({
        quantityKey: "tipDeflection",
        quantity: "Tip deflection",
      }),
    ).toBe("Durchbiegung am Ende");
  });

  test("the key names the entry, whatever the English text says", () => {
    expect(
      handCheckQuantity({
        quantityKey: "tipDeflection",
        quantity: "Deflection of the tip",
      }),
    ).toBe("Durchbiegung am Ende");
  });

  test.each(published.map(({ file, check }) => [file, check]))(
    "%s is translated",
    (_file, check) => {
      expect(handCheckQuantity(check)).not.toBe(check.quantity);
    },
  );

  test("a file written before the key shows its quantity translated", () => {
    expect(beforeKey).not.toBeNull();
    expect(beforeKey?.quantityKey).toBeUndefined();
    expect(beforeKey?.quantity).toBe("Largest von Mises stress");
    expect(handCheckQuantity(beforeKey!)).toBe("Größte Von-Mises-Spannung");
  });
});

test("an English quantity reads as written", () => {
  expect(
    handCheckQuantity({
      quantityKey: "tipDeflection",
      quantity: "Tip deflection",
    }),
  ).toBe("Tip deflection");
});

test("a key no catalog holds is an error, not English in its place", () => {
  expect(() =>
    handCheckQuantity({
      quantityKey: "mysteryQuantity",
      quantity: "Tip deflection",
    }),
  ).toThrow('"mysteryQuantity" has no entry in i18n/messages/handCheck.ts');
});

test("without a key, English no catalog holds is an error", () => {
  expect(() => handCheckQuantity({ quantity: "Mystery quantity" })).toThrow(
    '"Mystery quantity" has no entry in i18n/messages/handCheck.ts',
  );
});

describe("the analysis file's hand check", () => {
  const block = (extra: Record<string, unknown>) => ({
    quantity: "Tip deflection",
    formula: "−P·L³ / (3·E·I)",
    reference: -1,
    unit: "mm",
    probe: { kind: "displacement", component: 1, cadFaceIds: [2] },
    assumes: { loads: [], supports: [], young: 210000, poisson: 0.3 },
    ...extra,
  });

  test("keeps the quantity key it was written with", () => {
    expect(parseHandCheck(block({ quantityKey: "tipDeflection" }))).toEqual(
      expect.objectContaining({
        quantityKey: "tipDeflection",
        quantity: "Tip deflection",
      }),
    );
  });

  test("written before the key, it opens without one", () => {
    expect("quantityKey" in parseHandCheck(block({}))).toBe(false);
  });

  test("refuses a quantity key that is not text", () => {
    expect(() => parseHandCheck(block({ quantityKey: 7 }))).toThrow(
      "quantityKey",
    );
  });
});
