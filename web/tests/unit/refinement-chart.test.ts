// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Unit test for the mesh refinement chart's layout (src/lib/refinementChart.ts,
// KOF-401): where each level lands, and the band the verdict is judged by.

import { describe, expect, test } from "bun:test";
import {
  bandLabel,
  chartLayout,
  type ChartBox,
} from "../../src/lib/refinementChart";
import {
  assessConvergence,
  DEFAULT_REFINEMENT_SETTINGS,
  levelSizes,
  type Extrapolator,
  type StudyLevel,
} from "../../src/lib/refinementStudy";

const settings = DEFAULT_REFINEMENT_SETTINGS;
const REFINEMENT_RATIO = settings.ratio;
const CONVERGED_TOLERANCE = settings.tolerance;

const box: ChartBox = { left: 50, right: 450, top: 20, bottom: 220 };
const base = { max: 8, min: 0.8, regions: {}, faces: {} };

function level(
  k: number,
  elements: number,
  maxDisplacement: number,
  maxVonMises: number | null = 100,
): StudyLevel {
  return {
    sizes: levelSizes(base, k, REFINEMENT_RATIO),
    meanEdgeLength: 6 / REFINEMENT_RATIO ** k,
    nodes: elements / 5,
    elements,
    maxDisplacement,
    maxVonMises,
  };
}

// The fit's answer stands in for the Rust one: f∞ = 2 for the levels below
// that extrapolate.
const toTwo: Extrapolator = () => ({ kind: "fit", limit: 2, order: 2 });
const notUsed: Extrapolator = () => {
  throw new Error("two levels are not extrapolated");
};

// The layout as the chart draws it: the study's verdict on the levels.
function layoutOf(
  levels: StudyLevel[],
  field: "displacement" | "stress",
  tolerance = settings.tolerance,
  extrapolate: Extrapolator = levels.length > 2 ? toTwo : notUsed,
) {
  const assessment =
    levels.length < 2
      ? null
      : assessConvergence(levels, tolerance, extrapolate);
  return chartLayout(levels, field, box, assessment, tolerance);
}

describe("chartLayout", () => {
  test("no levels yet: nothing to draw", () => {
    const layout = layoutOf([], "displacement");
    expect(layout.points).toEqual([]);
    expect(layout.band).toBeNull();
  });

  test("one level sits in the middle of the plot", () => {
    const layout = layoutOf([level(0, 1000, 1.0)], "displacement");
    expect(layout.points[0].x).toBeCloseTo(250, 9);
    expect(layout.points[0].y).toBeCloseTo(120, 9);
  });

  // The element count grows geometrically, so the axis is logarithmic: the
  // middle level of three, at the geometric mean, lands in the middle.
  test("the element axis is logarithmic", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0), level(1, 4000, 1.1), level(2, 16000, 1.12)],
      "displacement",
    );
    const [first, middle, last] = layout.points.map((p) => p.x);
    expect(first).toBeLessThan(middle);
    expect(middle - first).toBeCloseTo(last - middle, 9);
  });

  test("a larger value sits higher", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0), level(1, 4000, 1.1)],
      "displacement",
    );
    expect(layout.points[1].y).toBeLessThan(layout.points[0].y);
  });

  // f(h) = f∞ − C·h², three levels: Richardson recovers f∞ = 2, and the band
  // is the verdict's ±2 % around it.
  test("the displacement band is ±2 % of the extrapolated value", () => {
    const disp = (k: number) => 2 - 0.5 * (1 / REFINEMENT_RATIO ** k) ** 2;
    const layout = layoutOf(
      [
        level(0, 1000, disp(0)),
        level(1, 2800, disp(1)),
        level(2, 8000, disp(2)),
      ],
      "displacement",
    );
    expect(layout.reference).toBeCloseTo(2, 9);
    expect(layout.extrapolated).toBe(true);
    expect(layout.band).not.toBeNull();
    expect(layout.band?.low).toBeCloseTo(2 * (1 - CONVERGED_TOLERANCE), 9);
    expect(layout.band?.high).toBeCloseTo(2 * (1 + CONVERGED_TOLERANCE), 9);
    // Every point and the band fit in the plot.
    for (const p of layout.points) {
      expect(p.y).toBeGreaterThanOrEqual(box.top);
      expect(p.y).toBeLessThanOrEqual(box.bottom);
    }
    expect(layout.bandY?.top).toBeGreaterThanOrEqual(box.top);
    expect(layout.bandY?.bottom).toBeLessThanOrEqual(box.bottom);
  });

  test("without an extrapolation the band sits around the finest level", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0), level(1, 2800, 1.1)],
      "displacement",
    );
    expect(layout.extrapolated).toBe(false);
    expect(layout.reference).toBeCloseTo(1.1, 9);
  });

  test("the stress view has no band: the verdict is on displacement", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0, 50), level(1, 2800, 1.1, 60)],
      "stress",
    );
    expect(layout.band).toBeNull();
    expect(layout.points.map((p) => p.value)).toEqual([50, 60]);
  });

  test("a level without stress has no point in the stress view", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0, null), level(1, 2800, 1.1, null)],
      "stress",
    );
    expect(layout.points).toEqual([]);
  });

  // KOF-424: the band is the study's own target.
  test("the band is the study's target around the reference", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0), level(1, 2800, 1.1)],
      "displacement",
      0.05,
    );
    expect(layout.band?.low).toBeCloseTo(1.1 * 0.95, 9);
    expect(layout.band?.high).toBeCloseTo(1.1 * 1.05, 9);
  });
});

// The band's label names the study's own target, not the default.
describe("bandLabel", () => {
  test("an extrapolated band names the value and the target", () => {
    const layout = layoutOf(
      [
        level(0, 1000, 2 - 0.5),
        level(1, 2800, 2 - 0.25),
        level(2, 8000, 2 - 0.125),
      ],
      "displacement",
      0.05,
    );
    expect(bandLabel(layout, 0.05)).toBe("Extrapolated 2.000 mm · ±5 %");
  });

  test("a band around the finest level says so, with the target", () => {
    const layout = layoutOf(
      [level(0, 1000, 1.0), level(1, 2800, 1.1)],
      "displacement",
      0.005,
    );
    expect(bandLabel(layout, 0.005)).toBe("±0.5 % of the finest level");
  });
});
