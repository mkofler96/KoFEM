// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Results panel's averaging setting (KOF-428): a known method and a
// threshold from 0 to 1, else refused; a new setting drops the manual legend
// limits picked for the old field values.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { DEFAULT_AVERAGING } = await import("../../src/lib/resultAveraging");

describe("setResultAveraging", () => {
  beforeEach(() => {
    useModelStore.getState().setResultAveraging(DEFAULT_AVERAGING);
  });

  test("starts at patch recovery everywhere, across bodies", () => {
    expect(useModelStore.getState().resultAveraging).toEqual({
      method: "patch",
      threshold: 1,
      acrossBodies: true,
    });
  });

  test("sets the method, threshold and body limit, and resets the legend", () => {
    useModelStore.getState().setLegendRange({ min: 0, max: 10 });
    const next = {
      method: "none" as const,
      threshold: 0.75,
      acrossBodies: false,
    };
    useModelStore.getState().setResultAveraging(next);
    expect(useModelStore.getState().resultAveraging).toEqual(next);
    expect(useModelStore.getState().legendRange).toBeNull();
  });

  test("refuses a threshold outside 0 to 1", () => {
    for (const threshold of [-0.1, 1.5, Number.NaN])
      expect(() =>
        useModelStore
          .getState()
          .setResultAveraging({ ...DEFAULT_AVERAGING, threshold }),
      ).toThrow(/threshold/);
  });

  test("refuses an unknown method", () => {
    expect(() =>
      useModelStore.getState().setResultAveraging({
        ...DEFAULT_AVERAGING,
        // @ts-expect-error -- the store refuses a method the type does not name
        method: "smooth",
      }),
    ).toThrow(/averaging/);
  });
});
