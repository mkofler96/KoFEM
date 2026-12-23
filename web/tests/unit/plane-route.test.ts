// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A 2D model (KOF-520) routes to the plane solve (planeRust.ts), which takes
// the model's own triangulation, edge loads and edge supports and nothing
// else. A 3D element, load or support cannot be on a 2D model at all
// (KOF-533, tests/types/solve-model.test-d.ts); a coupling, a tie, a contact,
// a temperature change or large deformation, which the user can set on any
// model, is refused by name rather than left out of the solve.

import { expect, test } from "bun:test";
import type {
  Material,
  PlaneSolveModel,
  VolumeSolveModel,
} from "../../src/workers/solverTypes";
import type { PlaneSolveInput } from "../../src/lib/solve/planeRust";
import { routeSolve } from "../../src/lib/solve/route";
import { modelAmgReason, solvePreconditioner } from "../../src/lib/solve/amg";

const plane: PlaneSolveInput = {
  idealisation: "plane_stress",
  thickness: 5,
  elementOrder: 1,
  frame: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
  mesh: {
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    triangles: [0, 1, 2],
    edgeMidpoints: [],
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

const steel: Material = {
  id: 1,
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  law: "linearElastic",
};

const base: PlaneSolveModel = {
  kind: "plane",
  materials: [steel],
  properties: [],
  plane,
};

// One linear tetrahedron, held at its base and pulled at its tip.
const tet: VolumeSolveModel = {
  kind: "volume",
  nodes: [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 1, y: 0, z: 0 },
    { id: 3, x: 0, y: 1, z: 0 },
    { id: 4, x: 0, y: 0, z: 1 },
  ],
  elements: [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
  materials: [steel],
  properties: [{ id: 1, materialId: 1 }],
  constraints: [1, 2, 3].flatMap((nodeId) =>
    [0, 1, 2].map((dof) => ({ nodeId, dof })),
  ),
  loads: [{ nodeId: 4, dof: 2, value: 1 }],
  elementOrder: 1,
};

test("a 2D model routes to the plane solve", () => {
  expect(routeSolve(base)).toEqual({ path: "plane" });
});

test("a 3D model routes by its elements, never to the plane solve", () => {
  expect(routeSolve(tet)).toEqual({ path: "solid" });
  expect(
    routeSolve({
      ...tet,
      elements: [{ id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 }],
    }),
  ).toEqual({ path: "shell" });
});

test("a 2D model refuses couplings, ties, contacts, temperature and large deformation", () => {
  const faces = [{ nodeIds: [1, 2, 3] }];
  const refusals: [Partial<PlaneSolveModel>, RegExp][] = [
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

test("the plane solve runs incomplete Cholesky and refuses AMG and Gauss–Seidel", () => {
  const route = routeSolve(base);
  const reason = modelAmgReason(base);
  expect(reason).toMatch(/2D/);
  expect(solvePreconditioner("incomplete-cholesky", route, reason, [])).toBe(
    "incomplete-cholesky",
  );
  expect(() => solvePreconditioner("amg", route, reason, [])).toThrow(
    "AMG multigrid is not available for this model (it does not support 2D models).",
  );
  expect(() => solvePreconditioner("gauss-seidel", route, reason, [])).toThrow(
    "Gauss–Seidel is not available for this model (it does not support 2D models).",
  );
});

test("a 3D model's AMG reason is the solid solver's", () => {
  expect(modelAmgReason(tet)).toBeNull();
  expect(modelAmgReason({ ...tet, elementOrder: 3 })).toMatch(
    /linear and quadratic/,
  );
});
