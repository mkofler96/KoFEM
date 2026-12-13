// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The number fields read the decimal comma a German user types, and the
// numbers they are prefilled with are written with one (KOF-622). Each
// parser and formatter goes through i18n/numbers in the app's language.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { useLocaleStore } from "../../src/i18n/useLocale";
import {
  formatDeformFactor,
  parseDeformFactor,
} from "../../src/lib/deformScale";
import { parseFaceSize } from "../../src/lib/faceSizes";
import { parseElementSize } from "../../src/lib/regions";
import { parseMeshSizes } from "../../src/lib/volumeMesh";
import { parsePercent } from "../../src/lib/resultAveraging";
import { parseRefinementSettings } from "../../src/lib/refinementStudy";
import { chartBound } from "../../src/lib/topOptChart";
import {
  defaultRepairWidth,
  repairableUnmeshedFaces,
} from "../../src/lib/meshOverlaps";
import { parseTopOptSettings } from "../../src/lib/topOptSettings";
import { DEFAULT_TOPOPT_SETTINGS } from "../../src/store/topOptSlice";
import { formatElementSize } from "../../src/lib/meshSizing";
import { fmt } from "../../src/lib/modelDisplay";
import { legendTicks } from "../../src/lib/legend";

describe("in German", () => {
  beforeAll(() => useLocaleStore.setState({ locale: "de" }));
  afterAll(() => useLocaleStore.setState({ locale: "en" }));

  test("the deformation scale reads and writes a decimal comma", () => {
    expect(parseDeformFactor("2,5")).toEqual({ factor: 2.5 });
    expect(formatDeformFactor(12.5)).toBe("12,5");
    expect(formatDeformFactor(1240.5)).toBe("1 240,5");
  });

  test("mesh sizes read a decimal comma", () => {
    expect(parseFaceSize("0,5")).toBe(0.5);
    expect(parseElementSize("2,5")).toBe(2.5);
    const sizes = parseMeshSizes("2,5", "0,25", [], []);
    expect([sizes.max, sizes.min]).toEqual([2.5, 0.25]);
    expect(formatElementSize(2.9537841)).toBe("2,95");
  });

  test("the averaging threshold reads a decimal comma", () => {
    expect(parsePercent("12,5")).toBe(12.5);
  });

  test("the refinement study reads a decimal comma", () => {
    const { settings } = parseRefinementSettings({
      levels: "3",
      ratio: "1,5",
      tolerance: "2,5",
    });
    expect(settings).toEqual({ levels: 3, ratio: 1.5, tolerance: 0.025 });
  });

  test("the optimization reads a decimal comma", () => {
    const state = { ...DEFAULT_TOPOPT_SETTINGS, volumeFraction: "0,3" };
    const { settings, errors } = parseTopOptSettings(state);
    expect(errors).toEqual({});
    expect(settings?.constraints.volumeFraction).toBe(0.3);
    expect(chartBound("volume", state)?.value).toBe(0.3);
  });

  test("the mesh repair reads and writes a decimal comma", () => {
    // 1.5 element sizes wide, written as the field shows it.
    expect(defaultRepairWidth("2,5")).toBe("3,75");
    expect(repairableUnmeshedFaces([], "0,5")).toEqual([]);
  });

  test("a value in a summary and on the legend has a decimal comma", () => {
    expect(fmt(1.909)).toBe("1,909");
    expect(
      legendTicks({
        title: "U",
        min: 0,
        max: 1.5,
        clampsAbove: false,
        clampsBelow: false,
      })[0].label,
    ).toBe("1,50e+0");
  });
});

describe("in English", () => {
  test("a comma is not a decimal separator", () => {
    expect(parseDeformFactor("2,5")).toEqual({ error: "enterNumber" });
    expect(parseFaceSize("0,5")).toBeNull();
    expect(parsePercent("12,5")).toBeNull();
  });
});
