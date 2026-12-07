// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// General contact (KOF-502) is an opt-in model setting that the all-solid
// path solves on linear elements, as it does a picked contact. Every other
// path refuses it by name, as it does a picked contact: the shell, coupled
// and auto-shell paths, second-order elements, the 2D plane solve, large
// deformation and topology optimization. With it off, the payload carries
// none and nothing changes.

import { expect, test } from "bun:test";
import type {
  Element,
  Node,
  PlaneSolveModel,
  TopOptPayload,
  VolumeSolveModel,
} from "../../src/workers/solverTypes";
import { routeSolve, routeTopOpt } from "../../src/lib/solve/route";
import { solvePayload, type SolveSource } from "../../src/lib/solve/payload";
import { generalContactSetting, isContactLimit } from "../../src/lib/contact";

const nodes: Node[] = [
  { id: 1, x: 0, y: 0, z: 0 },
  { id: 2, x: 1, y: 0, z: 0 },
  { id: 3, x: 0, y: 1, z: 0 },
  { id: 4, x: 0, y: 0, z: 1 },
];
const tet: Element = {
  id: 1,
  type: "CTETRA",
  nodeIds: [1, 2, 3, 4],
  propertyId: 1,
};
const tri: Element = {
  id: 2,
  type: "CTRIA3",
  nodeIds: [1, 2, 3],
  propertyId: 2,
};
const steel = {
  id: 1,
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  expansion: 1.2e-5,
};
const base: VolumeSolveModel = {
  kind: "volume",
  nodes,
  elements: [tet],
  materials: [steel],
  properties: [{ id: 1, materialId: 1, discretization: "solid" }],
  constraints: [],
  loads: [],
  generalContact: { limit: null },
};
const shellProperty = {
  id: 2,
  materialId: 1,
  discretization: "shell" as const,
  thickness: 1,
};
const REFUSAL = /contact between all bodies/i;

test("a linear solid model solves general contact on the solid path", () => {
  expect(routeSolve(base)).toEqual({ path: "solid" });
});

test("a shell model refuses general contact", () => {
  expect(() =>
    routeSolve({
      ...base,
      elements: [tri],
      properties: [...base.properties, shellProperty],
    }),
  ).toThrow(REFUSAL);
});

test("a mixed shell and solid model refuses general contact", () => {
  expect(() =>
    routeSolve({
      ...base,
      elements: [tet, tri],
      properties: [...base.properties, shellProperty],
    }),
  ).toThrow(REFUSAL);
});

test("a body solved as a shell refuses general contact", () => {
  expect(() =>
    routeSolve({
      ...base,
      properties: [{ id: 1, materialId: 1, discretization: "shell" }],
    }),
  ).toThrow(REFUSAL);
});

test("a model with a coupling refuses general contact", () => {
  expect(() =>
    routeSolve({
      ...base,
      couplings: [
        {
          name: "RP1",
          kind: "distributing",
          dofs: [0, 1, 2, 3, 4, 5],
          refNodeId: 1,
          faces: [{ nodeIds: [2, 3, 4] }],
        },
      ],
    }),
  ).toThrow(REFUSAL);
});

test("second-order elements refuse general contact", () => {
  expect(() => routeSolve({ ...base, elementOrder: 2 })).toThrow(
    /contact between all bodies.*linear/i,
  );
});

test("large deformation refuses general contact", () => {
  expect(() =>
    routeSolve({ ...base, largeDeformation: { increments: 5 } }),
  ).toThrow(REFUSAL);
});

test("a 2D model refuses general contact", () => {
  const plane: PlaneSolveModel = {
    kind: "plane",
    materials: [steel],
    properties: base.properties,
    generalContact: { limit: null },
    plane: {
      kind: "plane-stress",
      vertices: [],
      triangles: [],
      bodies: [],
      supports: [],
      loads: [],
      elementOrder: 1,
    } as unknown as PlaneSolveModel["plane"],
  };
  expect(() => routeSolve(plane)).toThrow(REFUSAL);
});

test("topology optimization refuses general contact", () => {
  const payload: TopOptPayload = {
    nodes,
    elements: [tet],
    materials: [steel],
    properties: base.properties,
    constraints: [],
    loads: [],
    generalContact: { limit: null },
    settings: {} as TopOptPayload["settings"],
  };
  expect(() => routeTopOpt(payload)).toThrow(REFUSAL);
});

test("with general contact off, the model routes as before", () => {
  const off = { ...base, generalContact: null };
  expect(routeSolve(off)).toEqual({ path: "solid" });
  expect(routeSolve({ ...off, elementOrder: 2 })).toEqual({ path: "solid" });
});

const source = (on: boolean, limit: number | null): SolveSource => ({
  nodes,
  elements: [tet],
  materials: [steel],
  properties: base.properties,
  constraints: [],
  loads: [],
  surfaceLoads: [],
  temperature: null,
  elementOrder: 1,
  solverMethod: null,
  tieGroups: [],
  couplingGroups: [],
  contactGroups: [],
  surfaceTriangles: null,
  surfaceFaceIds: null,
  largeDeformation: false,
  loadIncrements: 10,
  bcGroups: [],
  loadGroups: [],
  planeMesh: null,
  generalContact: on,
  contactLimit: limit,
});

test("the solve request carries the setting only when it is on", () => {
  const off = solvePayload(source(false, 0.3));
  expect(off.kind === "volume" && off.generalContact).toBeNull();
  const auto = solvePayload(source(true, null));
  expect(auto.kind === "volume" && auto.generalContact).toEqual({
    limit: null,
  });
  const set = solvePayload(source(true, 0.3));
  expect(set.kind === "volume" && set.generalContact).toEqual({ limit: 0.3 });
});

test("the setting helper and the limit check", () => {
  expect(generalContactSetting(false, 1)).toBeNull();
  expect(generalContactSetting(true, null)).toEqual({ limit: null });
  expect(isContactLimit(0.2)).toBe(true);
  for (const wrong of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    expect(isContactLimit(wrong)).toBe(false);
});
