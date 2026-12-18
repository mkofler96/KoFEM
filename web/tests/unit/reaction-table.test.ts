// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A reactions table keeps its numbers short (KOF-631): a moment of
// 1.09e9 N·mm read as 1090000000 and pushed the table past the panel. Values
// from 0.01 up to 100 000 show as they are; a table outside that is shown
// in a power of ten, named once in its header.

import { describe, expect, test } from "bun:test";
import {
  powerOfTen,
  reactionComponent,
  reactionTableExponent,
} from "../../src/lib/solve/reactions";

describe("reactionTableExponent", () => {
  test("a table from 0.01 up to 100 000 is shown as it is", () => {
    for (const scale of [0, 0.01, 1, 10000, 99999])
      expect(reactionTableExponent(scale)).toBe(0);
  });

  test("a larger or smaller table is shown in a power of ten", () => {
    expect(reactionTableExponent(1.09e9)).toBe(9);
    expect(reactionTableExponent(3.73e5)).toBe(3);
    expect(reactionTableExponent(2.5e-4)).toBe(-6);
  });

  test("its largest value then reads in at most four digits before the point", () => {
    const scale = 1.09e9;
    const exponent = reactionTableExponent(scale);
    expect(
      reactionComponent(scale / 10 ** exponent, scale / 10 ** exponent),
    ).toBe("1.09");
    expect(powerOfTen(exponent)).toBe("×10⁹");
    expect(powerOfTen(-6)).toBe("×10⁻⁶");
  });

  test("refuses a scale that is no magnitude", () => {
    expect(() => reactionTableExponent(-1)).toThrow();
    expect(() => reactionTableExponent(Number.NaN)).toThrow();
  });
});
