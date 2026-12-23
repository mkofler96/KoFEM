// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: a minimum-volume limit before any run. Choosing minimum volume on
// a model that was never optimized solves the full part once and starts the
// limit at twice its compliance. That value must be the one a finished run
// reports (TopOptRunResult.fullCompliance, PR #801), so the limit does not
// depend on whether the model ran before. Each model is solved both ways
// through the functions the solver worker calls: a minimum-compliance run
// with the Optimize panel's default settings, and the full-part solve with
// the settings the panel sends for it.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  optimizePlaneInRust,
  optimizeShellInRust,
  optimizeSolidInRust,
  planeTopologyRun,
  shellTopologyRun,
  solidTopologyRun,
} from "../../src/lib/solve/topOptRust.ts";
import { buildShellEngineInputs } from "../../src/lib/solve/shell.ts";
import { keepSolidAtVertices } from "../../src/lib/solve/keepSolid.ts";
import {
  DEFAULT_TOPOPT_SETTINGS,
  startingComplianceLimit,
} from "../../src/store/topOptSlice.ts";
import {
  fullPartSettings,
  parseTopOptSettings,
} from "../../src/lib/topOptSettings.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

function ignore() {
  return undefined;
}

// The worker's full-part step: measure the built run without a step.
function fullCompliance(run) {
  return run.fullCompliance();
}

// What the panel sends for a new optimization.
function defaultSettings() {
  const { settings, errors } = parseTopOptSettings(DEFAULT_TOPOPT_SETTINGS);
  if (settings === null) throw new Error(JSON.stringify(errors));
  return settings;
}

// Kuhn split of a cube (corner c = bit0·x + bit1·y + bit2·z) along 0 → 7.
const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];

// A 1000 × 100 × 100 mm steel cantilever of nx × ny × nz cubes, six tets
// each, clamped at x = 0 with 10 kN down over the x = 1000 face.
function beam(nx, ny, nz) {
  const [L, H, W] = [1000, 100, 100];
  const index = (i, j, k) => i + (nx + 1) * (j + (ny + 1) * k);
  const vertices = [];
  for (let k = 0; k <= nz; k++)
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++)
        vertices.push([(L * i) / nx, (H * j) / ny, (W * k) / nz]);
  const tets = [];
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const corner = (bits) =>
          index(i + (bits & 1), j + ((bits >> 1) & 1), k + ((bits >> 2) & 1));
        for (const tet of KUHN) tets.push(tet.map(corner));
      }
  const tip = vertices.flatMap(([x], v) => (x >= L - 1e-9 ? [v] : []));
  return {
    nodes: vertices.map(([x, y, z], v) => ({ id: v + 1, x, y, z })),
    elements: tets.map((corners, e) => ({
      id: e + 1,
      type: "CTETRA",
      nodeIds: corners.map((v) => v + 1),
      propertyId: 1,
    })),
    materials: [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
    ],
    properties: [{ id: 1, materialId: 1 }],
    constraints: vertices.flatMap(([x], v) =>
      x <= 1e-9 ? [0, 1, 2].map((dof) => ({ nodeId: v + 1, dof })) : [],
    ),
    loads: tip.map((v) => ({
      nodeId: v + 1,
      dof: 1,
      value: -10000 / tip.length,
    })),
    surfaceLoads: [],
  };
}

// A 200 × 100 mm plane-stress plate of 10 mm cells, clamped along x = 0,
// 1 kN down at the middle of the right edge.
function plate() {
  const [nx, ny, h] = [20, 10, 10];
  const id = (i, j) => j * (nx + 1) + i;
  const vertices = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) vertices.push(i * h, j * h, 0);
  const triangles = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      triangles.push(
        ...[id(i, j), id(i + 1, j), id(i + 1, j + 1)],
        ...[id(i, j), id(i + 1, j + 1), id(i, j + 1)],
      );
  const left = [];
  for (let j = 0; j < ny; j++) left.push([id(0, j), id(0, j + 1)]);
  const middle = ny / 2;
  return {
    idealisation: "plane_stress",
    thickness: 10,
    elementOrder: 1,
    frame: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] },
    mesh: {
      vertices,
      triangles,
      edgeMidpoints: [],
      materialOfTriangle: new Array(triangles.length / 3).fill(0),
    },
    materials: [{ young_modulus: 210000, poisson_ratio: 0.3 }],
    edgeGroups: [
      { edges: left },
      {
        edges: [
          [id(nx, middle - 1), id(nx, middle)],
          [id(nx, middle), id(nx, middle + 1)],
        ],
      },
    ],
    supports: [{ group: 0, ux: 0, uy: 0 }],
    loads: [{ group: 1, kind: "force", force: [0, -1000] }],
  };
}

// A 100 × 100 mm steel shell plate, 2 thick, of n×n cells of two facets,
// held on its boundary with a unit load down on every interior node.
function shellPlate(n) {
  const side = 100;
  const id = (i, j) => i * (n + 1) + j + 1;
  const nodes = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++)
      nodes.push({ id: id(i, j), x: (side * i) / n, y: (side * j) / n, z: 0 });
  const elements = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const corners = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)];
      for (const facet of [
        [0, 1, 2],
        [0, 2, 3],
      ])
        elements.push({
          id: elements.length + 1,
          type: "CTRIA3",
          nodeIds: facet.map((corner) => corners[corner]),
          propertyId: 1,
        });
    }
  const constraints = [];
  const loads = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++) {
      if (i === 0 || j === 0 || i === n || j === n)
        for (const dof of [0, 1, 2])
          constraints.push({ nodeId: id(i, j), dof });
      else loads.push({ nodeId: id(i, j), dof: 2, value: -1 });
    }
  return {
    nodes,
    elements,
    materials: [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 1 },
    ],
    properties: [{ id: 1, materialId: 1, thickness: 2 }],
    constraints,
    loads,
  };
}

// Both values, and the limits the panel would fill from each. The same
// solve on the same model: equal to the last bit.
function expectSameStart(measured, finished) {
  expect(measured).toBeGreaterThan(0);
  expect(measured).toBe(finished);
  expect(startingComplianceLimit(measured)).toBe(
    startingComplianceLimit(finished),
  );
}

describe("the full part's compliance before any run", () => {
  test("a solid beam gives the value a finished run reports", () => {
    const model = beam(12, 2, 2);
    const finished = optimizeSolidInRust(
      fem,
      { ...model, settings: defaultSettings() },
      ignore,
      ignore,
    );
    const measured = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(undefined) },
      ignore,
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
  });

  test("a solid beam with a region kept empty gives the value a finished run reports", () => {
    const model = beam(12, 2, 2);
    // The middle cells of the beam: a hole the design keeps.
    const passive = { void: [36, 37, 38, 39, 40, 41] };
    const finished = optimizeSolidInRust(
      fem,
      { ...model, settings: { ...defaultSettings(), passive } },
      ignore,
      ignore,
    );
    const measured = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(passive) },
      ignore,
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
    const whole = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(undefined) },
      ignore,
      fullCompliance,
    );
    expect(measured).toBeGreaterThan(whole);
  });

  test("a 2D plate gives the value a finished run reports", () => {
    const input = plate();
    const finished = optimizePlaneInRust(
      fem,
      input,
      defaultSettings(),
      ignore,
      ignore,
    );
    const measured = planeTopologyRun(
      fem,
      input,
      fullPartSettings(undefined),
      ignore,
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
  });

  test("a shell plate gives the value a finished run reports", () => {
    const plate = shellPlate(8);
    const inputs = buildShellEngineInputs(plate);
    // The plate's point loads sit on every node its supports leave free, so
    // keeping loads and supports solid would leave nothing to design.
    const finished = optimizeShellInRust(
      fem,
      inputs,
      { ...defaultSettings(), keepLoadsAndSupportsSolid: false },
      ignore,
      ignore,
      keepSolidAtVertices(plate),
    );
    const measured = shellTopologyRun(
      fem,
      inputs,
      fullPartSettings(undefined),
      ignore,
      keepSolidAtVertices(plate),
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
  });

  test("a minimum-volume run starts from the same full part", () => {
    const model = beam(12, 2, 2);
    const measured = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(undefined) },
      ignore,
      fullCompliance,
    );
    const finished = optimizeSolidInRust(
      fem,
      {
        ...model,
        settings: {
          ...defaultSettings(),
          objective: "min_volume",
          constraints: {
            complianceLimit: Number(startingComplianceLimit(measured)),
          },
          maxIterations: 5,
        },
      },
      ignore,
      ignore,
    );
    expectSameStart(measured, finished.fullCompliance);
  });
});
