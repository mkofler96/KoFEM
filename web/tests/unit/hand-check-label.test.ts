// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An example's reference value comes from a hand calculation, a NAFEMS
// target or a published value; its formula text names which (KOF-634). The
// Results panel puts that text after a label, so the label must not call
// every reference a hand calculation.

import { describe, expect, test } from "bun:test";
import { inLocale } from "../../src/i18n/messages";
import { resultsMessages } from "../../src/i18n/messages/results";

const english = inLocale(resultsMessages, "en");

describe("the label in front of an example's reference", () => {
  test("is 'reference', whatever its source", () => {
    expect(english.reference).toBe("reference");
  });

  test("no message calls the reference a hand calculation", () => {
    const texts = [
      english.handCheckChanged,
      english.handCheckUnreadable("why"),
      english.reference,
    ];
    expect(texts.filter((text) => /hand calculation/i.test(text))).toEqual([]);
  });
});
