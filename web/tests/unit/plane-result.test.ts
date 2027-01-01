// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The out-of-plane result of a 2D model (KOF-522): σzz under plane strain,
// εzz under plane stress, read from the plane solve's corner states and
// plotted node-averaged like the stress components
// (integration/plane-result.test.mjs). A result offers the field of its own
// idealisation only.

import { describe, expect, test } from "bun:test";
import {
  resultCarriesField,
  resultTypesOf,
  resultUnit,
} from "../../src/lib/resultField";
import type { ResultType } from "../../src/store/resultsSlice";
import { outOfPlaneOf } from "../../src/lib/planeResult";
import { PLANE_STRESS_STRIDE } from "../../src/lib/solve/planeRust";
import { uniformStress } from "../../src/lib/stressFields";

// Two corner states of the Rust layout: σxx σyy τxy σzz εzz vm σ1 σ2 σ3.
const corners = Float64Array.from([
  ...[10, 20, 0, 9, -4e-5, 0, 0, 0, 0],
  ...[30, 40, 0, 21, -1e-4, 0, 0, 0, 0],
]);

describe("outOfPlaneOf", () => {
  test("plane strain reads σzz, plane stress εzz", () => {
    expect(PLANE_STRESS_STRIDE).toBe(9);
    expect([...outOfPlaneOf(corners, "plane_strain")]).toEqual([9, 21]);
    expect([...outOfPlaneOf(corners, "plane_stress")]).toEqual([-4e-5, -1e-4]);
  });
});

const result = {
  displacements: new Float64Array(9),
  plane: {
    idealisation: "plane_stress" as const,
    order: 1 as const,
    outOfPlane: Float64Array.from([1, 2, 3]),
  },
};

describe("the out-of-plane field", () => {
  test("a result offers the field of its idealisation only", () => {
    const fields = resultTypesOf(result, [0, 0, 1]);
    expect(fields).toContain("Out-of-plane strain εzz");
    expect(fields).not.toContain("Out-of-plane stress σzz");
    expect(resultTypesOf(null, null)).not.toContain("Out-of-plane strain εzz");
  });

  test("a 2D result lists σzz once and no field the plane holds at zero (KOF-631)", () => {
    const strain = {
      ...result,
      plane: { ...result.plane, idealisation: "plane_strain" as const },
    };
    const fields = resultTypesOf(strain, [0, 0, 1]);
    expect(fields.filter((f) => f.endsWith("σzz"))).toEqual([
      "Out-of-plane stress σzz",
    ]);
    for (const zero of ["Uz", "Shear stress τyz", "Shear stress τzx"])
      expect(fields).not.toContain(zero);
    expect(fields).toContain("Uy");
    expect(fields).toContain("Shear stress τxy");
    expect(resultTypesOf(result, [0, 0, 1])).not.toContain("Normal stress σzz");
  });

  test("a 2D section across y drops what is zero across y", () => {
    const fields = resultTypesOf(result, [0, -1, 0]);
    for (const zero of [
      "Uy",
      "Normal stress σyy",
      "Shear stress τxy",
      "Shear stress τyz",
    ])
      expect(fields).not.toContain(zero);
    expect(fields).toContain("Uz");
    expect(fields).toContain("Shear stress τzx");
  });

  test("a tilted 2D section keeps every global component", () => {
    const tilt = 1 / Math.sqrt(3);
    const fields = resultTypesOf(result, [tilt, tilt, tilt]);
    for (const kept of [
      "Ux",
      "Uy",
      "Uz",
      "Normal stress σzz",
      "Shear stress τxy",
      "Shear stress τyz",
      "Shear stress τzx",
    ])
      expect(fields).toContain(kept);
  });

  test("a 2D result carries exactly the fields it offers (KOF-683)", () => {
    const across = [0, 0, 1];
    const carries = (field: ResultType) =>
      resultCarriesField(result, field, across);
    expect(carries("Uz")).toBe(false);
    expect(carries("Out-of-plane stress σzz")).toBe(false);
    expect(carries("Uy")).toBe(true);
    expect(carries("Out-of-plane strain εzz")).toBe(true);
    // The same field across another plane.
    expect(resultCarriesField(result, "Uz", [0, 1, 0])).toBe(true);
  });

  test("plane strain carries the normal stress across its plane, which it only lists as out-of-plane (KOF-683)", () => {
    const stressed = (idealisation: "plane_stress" | "plane_strain") => ({
      ...result,
      plane: { ...result.plane, idealisation },
      stress: uniformStress(Float64Array.from([10, 20, 9, 0, 0, 0])),
    });
    const strain = stressed("plane_strain");
    expect(resultCarriesField(strain, "Normal stress σzz", [0, 0, 1])).toBe(
      true,
    );
    expect(resultCarriesField(strain, "Normal stress σyy", [0, -1, 0])).toBe(
      true,
    );
    expect(resultCarriesField(strain, "Shear stress τyz", [0, 0, 1])).toBe(
      false,
    );
    expect(
      resultCarriesField(
        stressed("plane_stress"),
        "Normal stress σzz",
        [0, 0, 1],
      ),
    ).toBe(false);
  });

  test("a 2D result needs its plane's normal", () => {
    expect(() => resultTypesOf(result, null)).toThrow();
  });

  test("εzz has no unit, σzz is in MPa", () => {
    expect(resultUnit("Out-of-plane strain εzz")).toBe("");
    expect(resultUnit("Out-of-plane stress σzz")).toBe("MPa");
  });
});
