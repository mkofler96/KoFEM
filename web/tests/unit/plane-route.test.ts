// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A 2D model (KOF-520) routes to the plane solve (planeRust.ts), which takes
// the model's own triangulation, edge loads and edge supports and nothing
// else: a 3D element, load or support, a coupling, a tie, a contact, a
// temperature change or large deformation is refused by name rather than
// left out of the solve.

import { expect, test } from "bun:test";
import type { SolveModel } from "../../src/workers/solverTypes";
import type { PlaneSolveInput } from "../../src/lib/solve/planeRust";
import { routeSolve } from "../../src/lib/solve/route";
import {
  amgUnavailableReason,
  preconditionerNotice,
  solvePreconditioner,
} from "../../src/lib/solve/amg";

const plane: PlaneSolveInput = {
  idealisation: "plane_stress",
  thickness: 5,
  elementOrder: 1,
  frame: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
  mesh: {
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    triangles: [0, 1, 2],
    materialOfTriangle: [0],
  },
  materials: [{ young_modulus: 210000, poisson_ratio: 0.3 }],
  edgeGroups: [{ edges: [[0, 2]] }, { edges: [[0, 1]] }, { edges: [[1, 2]] }],
  supports: [
    { group: 0, ux: 0 },
    { group: 1, uy: 0 },
  ],
  loads: [{ group: 2, kind: "pressure", pressure: 1 }],
};

const base: SolveModel = {
  nodes: [],
  elements: [],
  materials: [
    { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
  ],
  properties: [],
  constraints: [],
  loads: [],
  plane,
};

test("a 2D model routes to the plane solve", () => {
  expect(routeSolve(base)).toEqual({ path: "plane", plane });
});

test("a 2D model with 3D elements, loads or supports is refused", () => {
  const withElements: SolveModel = {
    ...base,
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 0, y: 1, z: 0 },
      { id: 4, x: 0, y: 0, z: 1 },
    ],
    elements: [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
  };
  expect(() => routeSolve(withElements)).toThrow(/2D model.*3D elements/);
  const withLoad: SolveModel = {
    ...base,
    loads: [{ nodeId: 1, dof: 0, value: 1 }],
  };
  expect(() => routeSolve(withLoad)).toThrow(/2D model.*3D elements/);
});

test("a 2D model refuses couplings, ties, contacts, temperature and large deformation", () => {
  const faces = [{ nodeIds: [1, 2, 3] }];
  const refusals: [Partial<SolveModel>, RegExp][] = [
    [
      {
        couplings: [
          { name: "C1", kind: "distributing", dofs: [], refNodeId: 9, faces },
        ],
      },
      /coupling/,
    ],
    [
      {
        tieGroups: [
          {
            name: "T1",
            facesA: faces,
            facesB: faces,
            extent: "full",
            searchDistance: 0.1,
          },
        ],
      },
      /tie/,
    ],
    [{ contacts: [{ name: "K1", facesA: faces, facesB: faces }] }, /contact/],
    [{ temperature: { formula: "10" } }, /temperature/],
    [{ largeDeformation: { increments: 5 } }, /large deformation/],
  ];
  for (const [extra, pattern] of refusals)
    expect(() => routeSolve({ ...base, ...extra })).toThrow(pattern);
});

test("the plane solve uses incomplete Cholesky and says why AMG is not used", () => {
  const route = routeSolve(base);
  const reason = amgUnavailableReason({
    elements: base.elements,
    properties: base.properties,
    elementOrder: 1,
    couplingCount: 0,
    plane: base.plane,
  });
  expect(reason).toMatch(/2D/);
  expect(solvePreconditioner("amg", route, reason, base.elements)).toBe(
    "incomplete-cholesky",
  );
  expect(
    solvePreconditioner("gauss-seidel", route, reason, base.elements),
  ).toBe("incomplete-cholesky");
  expect(preconditionerNotice("amg", "incomplete-cholesky", reason)).toMatch(
    /2D/,
  );
});
