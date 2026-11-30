// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The coarse section the 2D basis prompt measures a body on (KOF-522): an
// eighth of the body's diagonal, no minimum; a body without points refuses.

import { describe, expect, test } from "bun:test";
import { basisSectionSizes } from "../../src/lib/planeBasis";

describe("basisSectionSizes", () => {
  test("is an eighth of the body's bounding-box diagonal, with no minimum", () => {
    const sizes = basisSectionSizes([
      [0, 0, 0],
      [30, 40, 0],
      [10, 5, 120],
    ]);
    expect(sizes.max).toBeCloseTo(130 / 8, 12);
    expect(sizes).toEqual({ max: sizes.max, min: 0, regions: {}, faces: {} });
  });

  test("refuses a body with no display tessellation", () => {
    expect(() => basisSectionSizes([])).toThrow(/no display tessellation/);
  });
});
