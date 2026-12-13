// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A letter in a number field is an error, never the number before it
// (KOF-626: "12a" was saved as 12). The support and load forms read their
// fields with parseDecimal (PR #793), which refuses it; each form says so.

import { describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { parseLoadVector, parsePressure, parseTieDistance } =
  await import("../../src/components/panel/bcFormUtils");
const { parseSupport } = await import("../../src/components/panel/supportForm");

function refusal<T>(parse: (onError: (message: string) => void) => T) {
  const errors: string[] = [];
  const value = parse((message) => errors.push(message));
  return { value, errors };
}

describe("12a in a field", () => {
  test("a force component is refused", () => {
    expect(
      refusal((onError) =>
        parseLoadVector(["0", "12a", "0"], "force", onError),
      ),
    ).toEqual({
      value: null,
      errors: ["Each force component must be a finite number"],
    });
  });

  test("a moment component is refused", () => {
    const { value, errors } = refusal((onError) =>
      parseLoadVector(["12a", "0", "0"], "moment", onError),
    );
    expect(value).toBeNull();
    expect(errors).toHaveLength(1);
  });

  test("a pressure is refused", () => {
    expect(refusal((onError) => parsePressure("12a", onError))).toEqual({
      value: null,
      errors: ["Pressure must be a non-zero finite number"],
    });
  });

  test("a support's value is refused", () => {
    expect(
      refusal((onError) =>
        parseSupport(
          [true, false, false, false, false, false],
          ["12a", "0", "0", "0", "0", "0"],
          onError,
        ),
      ),
    ).toEqual({
      value: null,
      errors: ["Prescribed displacement must be a finite number"],
    });
  });

  test("a tie's search distance is refused", () => {
    const { value, errors } = refusal((onError) =>
      parseTieDistance("12a", onError),
    );
    expect(value).toBeNull();
    expect(errors).toHaveLength(1);
  });
});
