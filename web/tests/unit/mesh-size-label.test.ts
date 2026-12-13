// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A mesh size as the app shows it (KOF-630): a study level's size is the
// typed size divided by a ratio, and "made with max 9.999999999999998 mm" is
// float noise, not a size anyone chose. Shown to three significant digits,
// like the study's level sizes.

import { describe, expect, test } from "bun:test";
import { meshSizeLabel } from "../../src/lib/meshSizing";

describe("a mesh size as shown", () => {
  test.each([
    [9.999999999999998, "10"],
    [20 / Math.SQRT2, "14.1"],
    [2.71, "2.71"],
    [0.271, "0.271"],
    [0.0123456, "0.0123"],
  ])("%d reads %s", (size, text) => {
    expect(meshSizeLabel(size, "en-US")).toBe(text);
  });

  test("in the user's language", () => {
    expect(meshSizeLabel(2.71, "de-DE")).toBe("2,71");
  });
});
