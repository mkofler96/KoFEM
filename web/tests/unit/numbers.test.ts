// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One number format per language (KOF-622): a German screen never shows "."
// as both the thousands and the decimal separator, and a number field reads
// the decimal comma the language writes.

import { describe, expect, test } from "bun:test";
import {
  formatExact,
  formatExponential,
  formatFixed,
  formatList,
  formatNumber,
  formatPoint,
  formatSignificant,
  parseDecimal,
  parseStored,
  shownText,
  storedText,
} from "../../src/i18n/numbers";

const DE = "de-DE";
const EN = "en-US";
const FR = "fr-FR";

describe("formatting", () => {
  test("German writes a decimal comma and groups thousands with a point", () => {
    expect(formatNumber(10000, DE)).toBe("10.000");
    expect(formatFixed(1.909, 3, DE)).toBe("1,909");
    expect(formatSignificant(2.9537841, 3, DE)).toBe("2,95");
    expect(formatExponential(1909, 3, DE)).toBe("1,909e+3");
  });

  test("English keeps the decimal point", () => {
    expect(formatFixed(1.909, 3, EN)).toBe("1.909");
    expect(formatExponential(-0.0123, 2, EN)).toBe("-1.23e-2");
    expect(formatSignificant(2.9537841, 3, EN)).toBe("2.95");
  });

  test("a German number's decimals always follow a comma", () => {
    expect([
      formatNumber(12345.678, DE, { maximumFractionDigits: 2 }),
      formatFixed(12345.678, 2, DE),
      formatSignificant(12345.678, 6, DE),
      formatExponential(12345.678, 3, DE),
    ]).toEqual(["12.345,68", "12345,68", "12345,7", "1,235e+4"]);
  });

  test("a prefilled value keeps every digit and reads back as itself", () => {
    expect(formatExact(1.2e-5, DE)).toBe("0,000012");
    expect(formatExact(7.85e-9, DE)).toBe("7,85e-9");
    for (const value of [0.1, Math.SQRT2, 210000, 7.85e-9])
      expect(parseDecimal(formatExact(value, DE), DE)).toBe(value);
  });

  test("a list of numbers is told apart from a decimal comma", () => {
    expect(formatList(["0,5", "1"], DE)).toBe("0,5; 1");
    expect(formatList(["0.5", "1"], EN)).toBe("0.5, 1");
  });

  test("a point's coordinates are told apart from a decimal comma", () => {
    expect(formatPoint([500, 50.5, 100], DE)).toBe("(500; 50,5; 100)");
    expect(formatPoint([500, 50.5, 100], EN)).toBe("(500, 50.5, 100)");
  });
});

describe("parseDecimal", () => {
  test("German reads the decimal comma", () => {
    expect(parseDecimal("500,5", DE)).toBe(500.5);
    expect(parseDecimal("0,3", DE)).toBe(0.3);
    expect(parseDecimal(" -2,5e3 ", DE)).toBe(-2500);
  });

  test("a decimal point is read in every language", () => {
    expect(parseDecimal("0.3", DE)).toBe(0.3);
    expect(parseDecimal("0.3", FR)).toBe(0.3);
    expect(parseDecimal("2.95", EN)).toBe(2.95);
  });

  test("French reads the decimal comma", () => {
    expect(parseDecimal("0,25", FR)).toBe(0.25);
  });

  test("English refuses a comma: it would be a thousands separator", () => {
    expect(parseDecimal("1,5", EN)).toBeNaN();
    expect(parseDecimal("1,000", EN)).toBeNaN();
  });

  test("a point is a decimal point in every language", () => {
    // A stored number is written with a point (storedText), so the point
    // never groups thousands, in German either.
    expect(parseDecimal("1.125", DE)).toBe(1.125);
    expect(parseDecimal("0.125", DE)).toBe(0.125);
  });

  test("empty, partial and doubled input is not a number", () => {
    for (const text of ["", "  ", "12abc", "1,2,3", "1.2,3", ",", "-", "e3"])
      expect(parseDecimal(text, DE)).toBeNaN();
  });

  test("what the app formats, it reads back", () => {
    for (const intl of [DE, EN, FR, "it-IT", "es-ES", "pt-BR"])
      for (const value of [0.3, 500.5, -2.75, 1.909e-4, 6.02e23])
        expect(parseDecimal(formatSignificant(value, 6, intl), intl)).toBe(
          value,
        );
  });
});

describe("shownText", () => {
  test("a number saved with a point shows in the language's format", () => {
    expect(shownText("0.5", DE)).toBe("0,5");
    expect(shownText("1.5e-3", DE)).toBe("1,5e-3");
    expect(shownText("0.5", EN)).toBe("0.5");
  });

  test("anything else shows as it was typed", () => {
    for (const text of ["0,3", "10", "", "abc", "0,"])
      expect(shownText(text, DE)).toBe(text);
  });
});

describe("storedText and parseStored", () => {
  test("a typed number is stored in the form every language reads", () => {
    expect(storedText("0,3", DE)).toBe("0.3");
    expect(storedText(" 2,5e3 ", DE)).toBe("2500");
    expect(storedText("0.3", EN)).toBe("0.3");
    expect(parseStored(storedText("0,3", DE))).toBe(0.3);
  });

  test("text that is not a number is stored as typed, and stays refused", () => {
    expect(storedText("abc", DE)).toBe("abc");
    expect(storedText("1,5", EN)).toBe("1,5");
    expect(parseStored("1,5")).toBeNaN();
    expect(parseStored("")).toBeNaN();
  });
});
