// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The out-of-plane result of a 2D model (KOF-522): σzz under plane strain,
// εzz under plane stress, read from the plane solve's corner states and
// plotted node-averaged like the stress components. A result offers the
// field of its own idealisation only.

import { describe, expect, test } from "bun:test";
import {
  nodalResultValues,
  resultTypesOf,
  resultUnit,
} from "../../src/lib/resultField";
import { outOfPlaneOf } from "../../src/lib/planeResult";
import { PLANE_STRESS_STRIDE } from "../../src/lib/solve/planeRust";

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

// One triangle, its three corners carrying 1, 2, 3.
const nodes = [
  { id: 0, x: 0, y: 0, z: 0 },
  { id: 1, x: 1, y: 0, z: 0 },
  { id: 2, x: 0, y: 1, z: 0 },
];
const elements = [
  { id: 0, type: "CPLANE3" as const, nodeIds: [0, 1, 2], propertyId: 1 },
];
const result = {
  displacements: new Float64Array(9),
  plane: {
    idealisation: "plane_stress" as const,
    outOfPlane: Float64Array.from([1, 2, 3]),
  },
};

describe("the out-of-plane field", () => {
  test("is plotted per node from the corners at it", () => {
    expect([
      ...(nodalResultValues(
        result,
        "Out-of-plane strain εzz",
        nodes,
        elements,
        "middle",
      ) ?? []),
    ]).toEqual([1, 2, 3]);
  });

  test("a result offers the field of its idealisation only", () => {
    const fields = resultTypesOf(result);
    expect(fields).toContain("Out-of-plane strain εzz");
    expect(fields).not.toContain("Out-of-plane stress σzz");
    expect(resultTypesOf(null)).not.toContain("Out-of-plane strain εzz");
  });

  test("εzz has no unit, σzz is in MPa", () => {
    expect(resultUnit("Out-of-plane strain εzz")).toBe("");
    expect(resultUnit("Out-of-plane stress σzz")).toBe("MPa");
  });
});
