// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Check convergence (KOF-492): re-solve the result's model at element order 2
// and judge how far the max displacement and the P99 von Mises moved. A path
// that cannot solve order 2 refuses in its own words, never re-solving order 1.

import { describe, expect, test } from "bun:test";
import {
  ORDER_CHECK_TOLERANCE,
  orderCheckPayload,
  orderCheckRefusal,
  orderCheckVerdict,
  relativeChange,
} from "../../src/lib/orderCheck";
import { shellOrderRefusal } from "../../src/lib/solve/refusals";
import type { SolveSource } from "../../src/lib/solve/payload";
import type { SolveRun, SolverResult } from "../../src/store/modelStore";

const steel = {
  id: 1,
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  color: "#4e79a7",
};

const tetModel: SolveSource = {
  nodes: [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 1, y: 0, z: 0 },
    { id: 3, x: 0, y: 1, z: 0 },
    { id: 4, x: 0, y: 0, z: 1 },
  ],
  elements: [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
  materials: [steel],
  properties: [{ id: 1, materialId: 1 }],
  constraints: [],
  loads: [],
  surfaceLoads: [],
  temperature: null,
  elementOrder: 1,
  solverMethod: "amg",
  tieGroups: [],
  couplingGroups: [],
  contactGroups: [],
  surfaceTriangles: null,
  surfaceFaceIds: null,
  largeDeformation: false,
  loadIncrements: 10,
};

const run = (patch: Partial<SolveRun> = {}): SolveRun => ({
  path: "solid",
  preconditioner: "amg",
  elementOrder: 1,
  largeDeformation: null,
  warnings: [],
  materials: [steel],
  properties: [{ id: 1, materialId: 1 }],
  ...patch,
});

const result = (r: SolveRun | undefined): SolverResult => ({
  displacements: new Float64Array(12),
  run: r,
});

describe("relativeChange", () => {
  test("is the signed change as a fraction of the first value", () => {
    expect(relativeChange(2, 4.08)).toBeCloseTo(1.04, 12);
    expect(relativeChange(10, 9.5)).toBeCloseTo(-0.05, 12);
  });

  test("refuses a first value of zero, which no change is relative to", () => {
    expect(() => relativeChange(0, 1)).toThrow();
  });
});

describe("orderCheckVerdict", () => {
  test("both within the tolerance: converged, with both changes", () => {
    const verdict = orderCheckVerdict(
      { maxDisplacement: 1, p99VonMises: 100 },
      { maxDisplacement: 1.012, p99VonMises: 103 },
    );
    expect(verdict.converged).toBe(true);
    expect(verdict.displacementChange).toBeCloseTo(0.012, 12);
    expect(verdict.stressChange).toBeCloseTo(0.03, 12);
    expect(verdict.text).toBe(
      "Converged: max |U| changed by 1.2 % and P99 σ_vm by 3 % at order 2, both within 5 %.",
    );
  });

  test("a displacement that doubles is flagged in plain words", () => {
    const verdict = orderCheckVerdict(
      { maxDisplacement: 1, p99VonMises: 100 },
      { maxDisplacement: 2.04, p99VonMises: 101 },
    );
    expect(verdict.converged).toBe(false);
    expect(verdict.text).toBe(
      "Not converged: max |U| changed by 104 % at order 2, more than 5 %. Solve with quadratic elements.",
    );
  });

  test("both beyond the tolerance are both named", () => {
    const verdict = orderCheckVerdict(
      { maxDisplacement: 1, p99VonMises: 100 },
      { maxDisplacement: 1.2, p99VonMises: 70 },
    );
    expect(verdict.converged).toBe(false);
    expect(verdict.text).toBe(
      "Not converged: max |U| changed by 20 % and P99 σ_vm by −30 % at order 2, more than 5 %. Solve with quadratic elements.",
    );
  });

  test("the tolerance is 5 %", () => {
    expect(ORDER_CHECK_TOLERANCE).toBe(0.05);
  });
});

describe("orderCheckPayload", () => {
  test("solves the mesh at order 2 with what the result was solved with", () => {
    const edited = { ...steel, young: 70000 };
    const payload = orderCheckPayload(
      { ...tetModel, materials: [edited], largeDeformation: false },
      run({ largeDeformation: { increments: 4 } }),
    );
    expect(payload.elementOrder).toBe(2);
    expect(payload.materials).toEqual([steel]);
    expect(payload.properties).toEqual([{ id: 1, materialId: 1 }]);
    expect(payload.largeDeformation).toEqual({ increments: 4 });
    expect(payload.elements).toBe(tetModel.elements);
  });
});

describe("orderCheckRefusal", () => {
  test("a linear solid result can be checked", () => {
    expect(orderCheckRefusal(result(run()), tetModel)).toBeNull();
  });

  test("a result opened from a file does not say how it was solved", () => {
    expect(orderCheckRefusal(result(undefined), tetModel)).toBe(
      "This result was opened from a file. Solve again to check it.",
    );
  });

  test("a result already at order 2 has no higher order to check against", () => {
    expect(orderCheckRefusal(result(run({ elementOrder: 2 })), tetModel)).toBe(
      "This result is already quadratic. Run a mesh refinement study to check it.",
    );
  });

  test("a shell model refuses order 2 in the solver's words", () => {
    const shellModel: SolveSource = {
      ...tetModel,
      elements: [{ id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 }],
      properties: [
        { id: 1, materialId: 1, discretization: "shell", thickness: 1 },
      ],
    };
    const shellRun = run({
      path: "shell",
      properties: shellModel.properties,
    });
    expect(orderCheckRefusal(result(shellRun), shellModel)).toBe(
      `Order 2 cannot be checked on this model. ${shellOrderRefusal(2)}`,
    );
  });
});
