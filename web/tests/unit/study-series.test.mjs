// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The convergence-study helpers the example page texts share
// (examples/validation/lib/study-series.mjs).

import { describe, expect, test } from "bun:test";
import {
  closerOnEveryMesh,
  fallsFromAbove,
  risesFromBelow,
  seriesErrors,
  seriesSizes,
} from "../../../examples/validation/lib/study-series.mjs";

const study = {
  series: [
    {
      order: 1,
      points: [
        { errPct: -9, maxElementSize: 4 },
        { errPct: -3, maxElementSize: 2 },
      ],
    },
    {
      order: 2,
      points: [
        { errPct: -4, maxElementSize: 4 },
        { errPct: -1, maxElementSize: 2 },
      ],
    },
  ],
};

describe("seriesErrors", () => {
  test("gives the errors of the series of that order", () => {
    expect(seriesErrors("page", study, 2)).toEqual([-4, -1]);
  });

  test("refuses a page without its study", () => {
    expect(() => seriesErrors("page", undefined, 2)).toThrow(
      "page: the page needs its study",
    );
  });

  test("refuses an order the study has no series of", () => {
    expect(() =>
      seriesErrors("page", { series: [study.series[0]] }, 2),
    ).toThrow("page: the study has no P2 series");
  });
});

describe("the direction a series converges from", () => {
  test("rises from below: every level low, each finer one closer", () => {
    expect(risesFromBelow([-9, -3, -1])).toBe(true);
    expect(risesFromBelow([-9, -3, 0.5])).toBe(false);
    expect(risesFromBelow([-3, -9])).toBe(false);
  });

  test("falls from above: every level high, each finer one closer", () => {
    expect(fallsFromAbove([2.5, 2, 1.6])).toBe(true);
    expect(fallsFromAbove([2.5, -0.1])).toBe(false);
    expect(fallsFromAbove([1, 2])).toBe(false);
  });
});

describe("seriesSizes", () => {
  test("gives the element size of each level of the series of that order", () => {
    expect(seriesSizes("page", study, 2)).toEqual([4, 2]);
  });

  test("refuses an order the study has no series of", () => {
    expect(() => seriesSizes("page", { series: [study.series[0]] }, 2)).toThrow(
      "page: the study has no P2 series",
    );
  });
});

describe("closerOnEveryMesh", () => {
  test("one series closer than another on every level", () => {
    expect(closerOnEveryMesh([-4, -1], [-9, -3])).toBe(true);
    expect(closerOnEveryMesh([-4, -3.5], [-9, -3])).toBe(false);
  });

  test("refuses series of different lengths", () => {
    expect(() => closerOnEveryMesh([-4], [-9, -3])).toThrow(
      "1 levels against 2",
    );
  });
});
