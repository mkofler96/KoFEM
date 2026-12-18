// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Results panel marks a safety factor below 1 and a displacement as large
// as the part (KOF-631): 0.934 read like a safe factor, and 9.5e8 mm on a
// 200 mm part came with no hint.

import { describe, expect, test } from "bun:test";
import { beyondThePart, unsafe } from "../../src/lib/resultWarnings";

describe("result warnings", () => {
  test("a safety factor below 1 is unsafe; 1 and above are not", () => {
    expect(unsafe(0.934)).toBe(true);
    expect(unsafe(1)).toBe(false);
    expect(unsafe(2.5)).toBe(false);
  });

  test("a displacement larger than the part is marked", () => {
    expect(beyondThePart("Displacement (magnitude)", 9.5e8, 200, false)).toBe(
      true,
    );
    expect(beyondThePart("Uy", -250, 200, false)).toBe(true);
    expect(beyondThePart("Displacement (magnitude)", 0.47, 1000, false)).toBe(
      false,
    );
  });

  test("a large-deformation solve and stress fields are never marked", () => {
    expect(beyondThePart("Displacement (magnitude)", 500, 200, true)).toBe(
      false,
    );
    expect(beyondThePart("Von Mises stress", 9e8, 200, false)).toBe(false);
  });

  test("refuses a part without size", () => {
    expect(() => beyondThePart("Ux", 1, 0, false)).toThrow();
  });
});
