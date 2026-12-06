// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Stress components and principal stresses as result fields (KOF-447): one
// value per element from the solve's tensors, on the chosen shell surface.
// Their average to the nodes runs in the Rust module and is tested in
// tests/integration/plotted-field.test.mjs.

import { describe, expect, test } from "bun:test";
import {
  computeResultRange,
  plottedField,
  DEFAULT_AVERAGING,
  resultFieldSymbol,
  resultUnit,
} from "../../src/lib/resultField";
import { readProbes } from "../../src/lib/resultProbe";
import {
  STRESS_FIELDS,
  type ElementStress,
  type SolverResult,
} from "../../src/store/resultsSlice";
import { principalStresses } from "../../src/lib/stressFields";
import type { Element, Node } from "../../src/store/modelStore";

const nodes: Node[] = [
  { id: 1, x: 0, y: 0, z: 0 },
  { id: 2, x: 1, y: 0, z: 0 },
  { id: 3, x: 0, y: 1, z: 0 },
  { id: 4, x: 1, y: 1, z: 0 },
];
// Two shell facets of equal area sharing the edge 2–3.
const elements: Element[] = [
  { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 },
  { id: 2, type: "CTRIA3", nodeIds: [2, 4, 3], propertyId: 1 },
];

// σxx σyy σzz τxy τyz τzx per facet corner; `uniform` gives every corner of a
// facet its facet's tensor (in principal axes or with a shear).
const uniform = (...facets: number[][]) =>
  Float64Array.from(facets.flatMap((t) => [...t, ...t, ...t]));
const stress: ElementStress = {
  top: uniform([11, 0, -1, 0, 0, 0], [31, 0, -2, 0, 0, 0]),
  middle: uniform([5, 0, 0, 0, 0, 0], [15, 0, 0, 0, 0, 0]),
  bottom: uniform([0, -1, 0, -2, 0, 0], [0, -3, 0, -4, 0, 0]),
};
const result: SolverResult = {
  displacements: new Float64Array(12),
  vonMises: Float64Array.from([1, 2]),
  stress,
};

describe("stress fields", () => {
  test("lists every component and both extreme principal stresses", () => {
    expect(STRESS_FIELDS).toEqual([
      "Normal stress σxx",
      "Normal stress σyy",
      "Normal stress σzz",
      "Shear stress τxy",
      "Shear stress τyz",
      "Shear stress τzx",
      "Max principal stress σ1",
      "Min principal stress σ3",
    ]);
    for (const field of STRESS_FIELDS) expect(resultUnit(field)).toBe("MPa");
    expect(resultFieldSymbol("Normal stress σyy")).toBe("σyy");
    expect(resultFieldSymbol("Max principal stress σ1")).toBe("σ1");
  });

  test("is null for a stress field when the result carries no tensors", () => {
    expect(
      plottedField(
        { displacements: new Float64Array(12) },
        "Normal stress σyy",
        nodes,
        elements,
        [],
        "top",
        DEFAULT_AVERAGING,
      ),
    ).toBeNull();
  });

  test("refuses tensors of another mesh", () => {
    const stale: SolverResult = {
      displacements: new Float64Array(12),
      stress: {
        top: uniform([1, 2, 3, 4, 5, 6]),
        middle: uniform([1, 2, 3, 4, 5, 6]),
        bottom: uniform([1, 2, 3, 4, 5, 6]),
      },
    };
    expect(() =>
      plottedField(
        stale,
        "Normal stress σxx",
        nodes,
        elements,
        [],
        "top",
        DEFAULT_AVERAGING,
      ),
    ).toThrow(/3 element corners for a mesh of 6/);
  });
});

describe("principalStresses", () => {
  const of = (t: number[]) => principalStresses(Float64Array.from(t), 0);

  test("sorts a diagonal tensor's entries", () => {
    const [s1, s2, s3] = of([5, -2, 7, 0, 0, 0]);
    expect(s1).toBeCloseTo(7, 12);
    expect(s2).toBeCloseTo(5, 12);
    expect(s3).toBeCloseTo(-2, 12);
  });

  test("gives ±τ for pure shear", () => {
    const [s1, s2, s3] = of([0, 0, 0, 4, 0, 0]);
    expect(s1).toBeCloseTo(4, 12);
    expect(s2).toBeCloseTo(0, 12);
    expect(s3).toBeCloseTo(-4, 12);
  });

  test("keeps the three invariants of a general tensor", () => {
    const [sx, sy, sz, txy, tyz, tzx] = [10, -3, 2, 4, -1.5, 2.5];
    const [s1, s2, s3] = of([sx, sy, sz, txy, tyz, tzx]);
    expect(s1 >= s2 && s2 >= s3).toBe(true);
    expect(s1 + s2 + s3).toBeCloseTo(sx + sy + sz, 9);
    expect(s1 * s2 + s2 * s3 + s3 * s1).toBeCloseTo(
      sx * sy + sy * sz + sz * sx - txy * txy - tyz * tyz - tzx * tzx,
      9,
    );
    expect(s1 * s2 * s3).toBeCloseTo(
      sx * sy * sz +
        2 * txy * tyz * tzx -
        sx * tyz * tyz -
        sy * tzx * tzx -
        sz * txy * txy,
      8,
    );
  });

  test("reads the tensor at its offset", () => {
    const [s1] = principalStresses(
      Float64Array.from([0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 0]),
      6,
    );
    expect(s1).toBeCloseTo(9, 12);
  });
});
