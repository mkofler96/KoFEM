// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The refinement study's verdict through the real Rust fit (KOF-564):
// assessConvergence hands each level's measured mean edge length and max
// displacement to extrapolateToZeroSize (crates/kofem-fem/src/convergence.rs),
// whose numerics crates/kofem-fem/tests/convergence.rs covers. This checks the
// wiring through the browser binding.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import {
  assessConvergence,
  DEFAULT_REFINEMENT_SETTINGS,
  levelSizes,
  verdictLine,
} from "../../src/lib/refinementStudy.ts";
import { extrapolateZeroSize } from "../../src/lib/zeroSizeExtrapolation.ts";

beforeAll(async () => {
  await loadFem();
});

const { ratio, tolerance } = DEFAULT_REFINEMENT_SETTINGS;
const base = { max: 8, min: 0.8, regions: {}, faces: {} };

const level = (k, meanEdgeLength, maxDisplacement) => ({
  sizes: levelSizes(base, k, ratio),
  meanEdgeLength,
  nodes: 1000 * 3 ** k,
  elements: 5000 * 3 ** k,
  maxDisplacement,
  maxVonMises: 100,
});

// φ(h) = 2 − 0.005·h² on meshes that asked for 8, 5.66 and 4 mm but measure
// 6, 4 and 3.4 mm: the minimum-size clamp keeps the finest level close to the
// one before. The finest level is still 2.9 % off; read with the requested
// ratio √2, the same values look converged to 0.3 %.
const MEASURED = [6.0, 4.0, 3.4];
const LIMIT = 2;
const disp = (h) => LIMIT - 0.005 * h ** 2;

describe("refinement study through extrapolateToZeroSize", () => {
  test("order and limit follow the measured sizes", () => {
    const levels = MEASURED.map((h, k) => level(k, h, disp(h)));
    const assessment = assessConvergence(
      levels,
      tolerance,
      extrapolateZeroSize,
    );
    expect(assessment.method).toBe("extrapolation");
    expect(assessment.observedOrder).toBeCloseTo(2, 6);
    expect(assessment.extrapolated).toBeCloseTo(LIMIT, 9);
    const finest = disp(MEASURED[2]);
    expect(assessment.estimatedError).toBeCloseTo((LIMIT - finest) / LIMIT, 8);
    expect(assessment.converged).toBe(false);
  });

  test("results that change direction are not in the asymptotic range", () => {
    const levels = [level(0, 6, 1.0), level(1, 4.3, 1.005), level(2, 3, 1.002)];
    const assessment = assessConvergence(
      levels,
      tolerance,
      extrapolateZeroSize,
    );
    expect(assessment.method).toBe("not-asymptotic");
    expect(assessment.extrapolated).toBeNull();
    expect(assessment.converged).toBe(false);
    expect(assessment.refusal).toMatch(/monoton/);
    expect(verdictLine(assessment, tolerance).text).toBe(
      "Not converged: no error estimate yet",
    );
  });

  // Bad input is an error, never a "not in the asymptotic range" verdict.
  test("a displacement that is not a number throws", () => {
    const levels = [
      level(0, 6, 1.0),
      level(1, 4, Number.NaN),
      level(2, 3, 1.2),
    ];
    expect(() =>
      assessConvergence(levels, tolerance, extrapolateZeroSize),
    ).toThrow(/not finite/);
  });
});
