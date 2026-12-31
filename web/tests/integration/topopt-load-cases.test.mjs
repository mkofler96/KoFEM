// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-685: an optimization under several load cases, through the functions
// the solver worker calls. Each design domain takes the cases from the
// payload: the full part is measured in its worst case, minimum compliance
// starts from the weighted mean, and a load any case carries reaches the
// checks. The method itself is tested in Rust (topology_load_cases.rs).

import { beforeAll, describe, expect, test } from "bun:test";
import {
  coupledTopologyRun,
  planeTopologyRun,
  shellTopologyRun,
  solidTopologyRun,
} from "../../src/lib/solve/topOptRust.ts";
import {
  coupledTopologyInputs,
  planeTopologyInput,
  shellTopologyInputs,
} from "../../src/lib/solve/topOptCases.ts";
import { keepSolidNodeIds } from "../../src/lib/solve/keepSolid.ts";
import { createPlaneModel } from "../../src/lib/solve/planeRust.ts";
import { routeTopOpt } from "../../src/lib/solve/route.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const SETTINGS = {
  method: "simp",
  objective: "min_compliance",
  constraints: { volumeFraction: 0.5 },
  filterRadius: "auto",
  maxIterations: 2,
  tolerance: 0.01,
  keepLoadsAndSupportsSolid: false,
  projection: false,
};

const STEEL = [
  { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
];

function ignore() {
  return undefined;
}

// A 60 × 10 × 10 mm cantilever of 6 cubes, 6 tets each, clamped at x = 0;
// `coupled` grips its end face by a point the loads act on.
function beam(coupled) {
  const id = (i, j, k) => 1 + i + 7 * (j + 2 * k);
  const nodes = [];
  for (let k = 0; k <= 1; k++)
    for (let j = 0; j <= 1; j++)
      for (let i = 0; i <= 6; i++)
        nodes.push({ id: id(i, j, k), x: 10 * i, y: 10 * j, z: 10 * k });
  const elements = [];
  for (let i = 0; i < 6; i++) {
    const corner = (bits) =>
      id(i + (bits & 1), (bits >> 1) & 1, (bits >> 2) & 1);
    for (const tet of [
      [0, 1, 3, 7],
      [0, 3, 2, 7],
      [0, 2, 6, 7],
      [0, 6, 4, 7],
      [0, 4, 5, 7],
      [0, 5, 1, 7],
    ])
      elements.push({
        id: elements.length + 1,
        type: "CTETRA",
        nodeIds: tet.map(corner),
        propertyId: 1,
      });
  }
  const at = (x) => nodes.filter((n) => n.x === x).map((n) => n.id);
  const tip = at(60);
  const reference = nodes.length + 1;
  if (coupled) nodes.push({ id: reference, x: 60, y: 5, z: 5 });
  const push = (dof, value) =>
    coupled
      ? [{ nodeId: reference, dof, value }]
      : tip.map((nodeId) => ({ nodeId, dof, value: value / tip.length }));
  return {
    model: {
      nodes,
      elements,
      materials: STEEL,
      properties: [{ id: 1, materialId: 1 }],
      constraints: at(0).flatMap((nodeId) =>
        [0, 1, 2].map((dof) => ({ nodeId, dof })),
      ),
      loads: [],
      surfaceLoads: [],
      ...(coupled
        ? {
            couplings: [
              {
                name: "Coupling1",
                kind: "distributing",
                dofs: [0, 1, 2, 3, 4, 5],
                refNodeId: reference,
                faces: [{ nodeIds: tip }],
              },
            ],
          }
        : {}),
      settings: SETTINGS,
    },
    push,
  };
}

// A 100 × 100 × 2 mm steel plate of 8 × 8 cells, clamped along x = 0.
function shell() {
  const n = 8;
  const id = (i, j) => i * (n + 1) + j + 1;
  const nodes = [];
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= n; j++)
      nodes.push({ id: id(i, j), x: 12.5 * i, y: 12.5 * j, z: 0 });
  const elements = [];
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const [a, b, c, d] = [
        id(i, j),
        id(i + 1, j),
        id(i + 1, j + 1),
        id(i, j + 1),
      ];
      for (const nodeIds of [
        [a, b, c],
        [a, c, d],
      ])
        elements.push({
          id: elements.length + 1,
          type: "CTRIA3",
          nodeIds,
          propertyId: 1,
        });
    }
  return {
    model: {
      nodes,
      elements,
      materials: STEEL,
      properties: [{ id: 1, materialId: 1, thickness: 2 }],
      constraints: nodes
        .filter((node) => node.x === 0)
        .flatMap(({ id: nodeId }) =>
          [0, 1, 2, 3, 4, 5].map((dof) => ({ nodeId, dof })),
        ),
      loads: [],
      surfaceLoads: [],
      settings: SETTINGS,
    },
    push: (dof, value) => [{ nodeId: id(n, 0), dof, value }],
  };
}

// A 100 × 50 mm plane-stress plate of 10 mm cells, clamped along x = 0, and
// its load case with a force on one edge at the right.
function plate(edge, force) {
  const [nx, ny, h] = [10, 5, 10];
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
      { edges: [[id(nx, edge), id(nx, edge + 1)]] },
    ],
    supports: [{ group: 0, ux: 0, uy: 0 }],
    loads: [{ group: 1, kind: "force", force }],
  };
}

// Each domain: a payload under the given cases (weight and loads), and its
// run, built as the solver worker builds it.
const [solidBeam, coupledBeam, plateShell] = [beam(false), beam(true), shell()];
const threeD = ({ model, push }) => ({
  loads: [push(1, -100), push(2, 180)],
  payload: (cases) => ({
    ...model,
    loads: cases[0].loads,
    ...(cases.length === 1
      ? {}
      : { loadCases: cases.map((c) => ({ ...c, surfaceLoads: [] })) }),
  }),
});
const DOMAINS = {
  solid: {
    ...threeD(solidBeam),
    run: (payload, finish) => solidTopologyRun(fem, payload, ignore, finish),
  },
  "level-set": {
    ...threeD({
      ...solidBeam,
      model: {
        ...solidBeam.model,
        settings: { ...SETTINGS, method: "level_set" },
      },
    }),
    run: (payload, finish) => solidTopologyRun(fem, payload, ignore, finish),
    startsFull: true,
  },
  shell: {
    ...threeD(plateShell),
    run: (payload, finish) =>
      shellTopologyRun(
        fem,
        shellTopologyInputs(payload),
        payload.settings,
        ignore,
        new Uint32Array(0),
        finish,
      ),
  },
  coupled: {
    ...threeD(coupledBeam),
    run: (payload, finish) =>
      coupledTopologyRun(
        fem,
        coupledTopologyInputs(payload, ignore),
        payload.settings,
        ignore,
        new Uint32Array(0),
        finish,
      ),
  },
  plane: {
    loads: [plate(0, [0, -1000]), plate(4, [2500, 0])],
    payload: (cases) => ({
      elements: [],
      settings: SETTINGS,
      plane: cases[0].loads,
      ...(cases.length === 1
        ? {}
        : {
            loadCases: cases.map(({ weight, loads: plane }) => ({
              weight,
              plane,
              loads: [],
              surfaceLoads: [],
            })),
          }),
    }),
    run: (payload, finish) =>
      planeTopologyRun(
        fem,
        planeTopologyInput(payload),
        payload.settings,
        ignore,
        finish,
      ),
  },
};

function measure(run) {
  const full = run.fullCompliance();
  const step = run.step();
  const start = step.compliance;
  step.free();
  return { full, start };
}

describe("an optimization under two load cases", () => {
  for (const [name, domain] of Object.entries(DOMAINS))
    test(`${name}: starts from the weighted mean and measures the worst case`, () => {
      const [first, second] = domain.loads;
      const alone = [first, second].map((loads) =>
        domain.run(domain.payload([{ weight: 1, loads }]), measure),
      );
      const both = domain.run(
        domain.payload([
          { weight: 1, loads: first },
          { weight: 3, loads: second },
        ]),
        measure,
      );
      expect(both.full / Math.max(...alone.map((c) => c.full))).toBeCloseTo(
        1,
        3,
      );
      expect(
        both.start / (0.25 * alone[0].start + 0.75 * alone[1].start),
      ).toBeCloseTo(1, 3);
    });

  test("the nodes kept solid are those of every case", () => {
    const [down, side] = [plateShell.push(2, -1), [{ nodeId: 40, dof: 2 }]];
    const { model } = plateShell;
    const kept = keepSolidNodeIds({
      ...model,
      loads: down,
      loadCases: [
        { weight: 1, loads: down, surfaceLoads: [] },
        { weight: 1, loads: side, surfaceLoads: [] },
      ],
    });
    expect(kept).toContain(40);
    expect(kept).toContain(down[0].nodeId);
  });

  test("a load no path can apply is refused in every case", () => {
    const { model, push } = solidBeam;
    const loads = push(1, -100);
    // A traction on an edge: no face to integrate it over.
    const onEdge = { type: "force", force: [0, 0, 1], faces: [[1, 2]] };
    const refused = (loadCases) => () =>
      routeTopOpt({ ...model, loads, ...loadCases });
    expect(refused({})).not.toThrow();
    expect(refused({ surfaceLoads: [onEdge] })).toThrow();
    expect(
      refused({
        loadCases: [
          { weight: 1, loads, surfaceLoads: [] },
          { weight: 1, loads, surfaceLoads: [onEdge] },
        ],
      }),
    ).toThrow();
  });
});

// Its loads moved into the closed cases: a static solve would have the
// supports only, and answer with a part at rest.
test("a 2D model with closed load cases refuses a static solve", () => {
  const model = createPlaneModel(fem, plate(4, [2500, 0]));
  try {
    model.assemble();
    const run = model.startSolve(1e-10);
    while (!run.advance(100));
    const solution = run.finish();
    expect(model.supportReactions(solution).length).toBeGreaterThan(0);
    model.closeLoadCase(1);
    const refusal = "1 closed load case";
    expect(() => model.checkLoadCase()).toThrow(refusal);
    expect(() => model.startSolve(1e-10)).toThrow(refusal);
    expect(() => model.supportReactions(solution)).toThrow(refusal);
    solution.free();
  } finally {
    model.free();
  }
});
