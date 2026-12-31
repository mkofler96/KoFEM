// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-685: a static solve under several load cases assembles and prepares its
// system once. On every solver path each case then has the result of a solve
// of its own, bit for bit, and a case that fails is named.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  solveCoupledSolidCasesInRust,
  solveSolidCasesInRust,
} from "../../src/lib/solve/amg.ts";
import { prepareAutoShellSolve } from "../../src/lib/solve/autoShell.ts";
import { buildCoupledEngineModel } from "../../src/lib/solve/coupled.ts";
import { solveCoupledCasesInRust } from "../../src/lib/solve/coupledRust.ts";
import { mapCases, oneCase } from "../../src/lib/solve/loadCaseRun.ts";
import {
  createPlaneModel,
  solvePlaneCasesInRust,
} from "../../src/lib/solve/planeRust.ts";
import { supportOwners } from "../../src/lib/solve/reactions.ts";
import { buildShellEngineModel } from "../../src/lib/solve/shell.ts";
import { solveShellCasesInRust } from "../../src/lib/solve/shellRust.ts";
import { weldTies } from "../../src/lib/solve/solid.ts";
import { tieWeighting } from "../../src/lib/solve/tieMortar.ts";
import { buildVertexIndexer } from "../../src/lib/solveMeshPacking.ts";
import {
  bars,
  beam,
  beamWithStrip,
  plate,
  shell,
} from "../support/load-case-models.mjs";
import { plateOnBlocks } from "../support/plate-on-blocks.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const neverAsk = () => {
  throw new Error("the CG iteration budget ran out");
};

// Load cases as the worker gives them, recording what they are asked.
function casesOf(loads) {
  const begun = [];
  return {
    begun,
    count: loads.length,
    loads: (index) => loads[index],
    begin: (index) => begun.push(index),
    of: async (index, work) => {
      try {
        return await work();
      } catch (cause) {
        throw new Error(`case ${index}: ${cause.message}`, { cause });
      }
    },
  };
}

const nodal = (loads) => ({ loads, surfaceLoads: [] });
const [solid, coupled, plateShell] = [beam(false), beam(true), shell()];
const pushes = ({ push }) => [
  nodal(push(1, -100)),
  nodal(push(2, 180)),
  nodal([...push(0, 50), ...push(1, 20)]),
];

const solveSolid =
  ({ model = solid.model, order = 1, method = "amg" }) =>
  (cases, log) => {
    const vid = buildVertexIndexer(model.nodes);
    return solveSolidCasesInRust(
      fem,
      model,
      cases,
      order,
      method,
      vid,
      vid,
      undefined,
      neverAsk,
      log,
    );
  };

// The pressure on the beam's top as a surface load, which an order-2 solve
// integrates in Rust.
const topPressure = {
  loads: [],
  surfaceLoads: [
    {
      type: "pressure",
      pressure: 2,
      faces: [
        [15, 16, 23],
        [15, 23, 22],
      ],
    },
  ],
};

function solveCoupledSolid(order) {
  return (cases, log) => {
    const { inputs, loadsUnder } = buildCoupledEngineModel(
      { ...coupled.model, elementOrder: order },
      () => undefined,
    );
    return solveCoupledSolidCasesInRust(
      fem,
      inputs,
      mapCases(cases, loadsUnder),
      order,
      "amg",
      undefined,
      neverAsk,
      log,
    );
  };
}

const mixed = beamWithStrip();

const two = bars();
const alongX = [-400, -900, -100].map((value) => nodal(two.push(value)));

const thinPlate = (() => {
  const { tip, ...model } = plateOnBlocks();
  const shelled = {
    ...model,
    materials: solid.model.materials,
    properties: [1, 2, 3].map((id) => ({
      id,
      materialId: 1,
      discretization: id === 1 ? "shell" : "solid",
    })),
  };
  const push = (dof, value) => tip.map((nodeId) => ({ nodeId, dof, value }));
  // The plate without the blocks, clamped at its end over them.
  const inPlate = new Set(
    model.elements
      .filter(({ propertyId }) => propertyId === 1)
      .flatMap(({ nodeIds }) => nodeIds),
  );
  const nodes = model.nodes.filter(({ id }) => inPlate.has(id));
  const faces = model.surfaceTriangles
    .map((face, index) => [face, model.surfaceFaceIds[index]])
    .filter(([face]) => face.every((id) => inPlate.has(id)));
  const alone = {
    ...shelled,
    nodes,
    elements: model.elements.filter(({ propertyId }) => propertyId === 1),
    properties: shelled.properties.slice(0, 1),
    constraints: nodes
      .filter(({ x }) => x === 0)
      .flatMap(({ id: nodeId }) => [0, 1, 2].map((dof) => ({ nodeId, dof }))),
    surfaceTriangles: faces.map(([face]) => face),
    surfaceFaceIds: faces.map(([, id]) => id),
  };
  return { onBlocks: shelled, alone, push };
})();

const solveAutoShell = (model, kind) => (cases, log) => {
  const prepared = prepareAutoShellSolve(model, new Set([1]), () => undefined);
  expect(prepared.kind).toBe(kind);
  const { solve } = prepared;
  return kind === "pure"
    ? solveShellCasesInRust(
        fem,
        solve,
        mapCases(cases, solve.bcsUnder),
        undefined,
        neverAsk,
        log,
        solve.supports,
      )
    : solveCoupledCasesInRust(
        fem,
        solve,
        mapCases(cases, (loads) => ({
          elementOrder: solve.elementOrder,
          bcs: solve.bcsUnder(loads),
        })),
        "amg",
        undefined,
        neverAsk,
        log,
        solve.supports,
      );
};

const PATHS = {
  "solid, AMG": { loads: pushes(solid), solve: solveSolid({}) },
  "solid, Gauss–Seidel": {
    loads: pushes(solid),
    solve: solveSolid({ method: "gauss-seidel" }),
  },
  "solid, quadratic": {
    loads: [...pushes(solid), topPressure],
    solve: solveSolid({ order: 2 }),
  },
  "solid, with weight and temperature": {
    loads: pushes(solid),
    solve: solveSolid({
      model: {
        ...solid.model,
        materials: solid.model.materials.map((material) => ({
          ...material,
          expansion: 1.2e-5,
        })),
        temperature: { formula: "10" },
        acceleration: {
          atOrigin: [0, 0, -9810],
          gradient: new Array(9).fill(0),
        },
      },
    }),
  },
  "solid with a prescribed displacement": {
    loads: pushes(solid),
    solve: solveSolid({
      model: {
        ...solid.model,
        constraints: solid.model.constraints.map((constraint) =>
          constraint.dof === 0
            ? { ...constraint, prescribedValue: 0.01 }
            : constraint,
        ),
      },
    }),
  },
  "solid, large deformation": {
    assembled: 0,
    loads: pushes(solid),
    solve: solveSolid({
      model: {
        ...solid.model,
        materials: solid.model.materials.map((material) => ({
          ...material,
          law: "neoHookean",
        })),
        largeDeformation: { increments: 2 },
      },
    }),
  },
  "solid with a constraint tie": {
    loads: alongX,
    solve: (cases, log) => {
      const { facesA, facesB } = two;
      const tied = weldTies(
        two.model.nodes,
        two.model.elements,
        [
          {
            name: "Tie1",
            facesA,
            facesB,
            extent: "full",
            searchDistance: 0,
            method: "mpc",
          },
        ],
        () => undefined,
        tieWeighting(1, fem),
      );
      return solveSolidCasesInRust(
        fem,
        {
          ...two.model,
          nodes: tied.solveNodes,
          elements: tied.tiedElements,
          constraintTies: tied.constraintTies,
        },
        cases,
        1,
        "amg",
        tied.vid,
        tied.vidTied,
        undefined,
        neverAsk,
        log,
      );
    },
  },
  "solid with a contact": {
    loads: alongX,
    solve: solveSolid({
      model: {
        ...two.model,
        contacts: [
          {
            name: "Contact1",
            facesA: two.facesA,
            facesB: two.facesB,
            finiteSliding: false,
          },
        ],
      },
    }),
  },
  "coupled solid": { loads: pushes(coupled), solve: solveCoupledSolid(1) },
  "coupled solid, quadratic": {
    loads: [...pushes(coupled), topPressure],
    solve: solveCoupledSolid(2),
  },
  shell: {
    loads: pushes(plateShell),
    solve: (cases, log) => {
      const { model } = plateShell;
      const { inputs, bcsUnder } = buildShellEngineModel(model);
      const vid = buildVertexIndexer(model.nodes);
      return solveShellCasesInRust(
        fem,
        inputs,
        mapCases(cases, bcsUnder),
        undefined,
        neverAsk,
        log,
        supportOwners(model.constraints, model.nodes.length, (id) =>
          vid(id, "support"),
        ),
      );
    },
  },
  "shell beside solid": {
    loads: pushes(mixed),
    solve: (cases, log) => {
      const { inputs, loadsUnder } = buildCoupledEngineModel(
        mixed.model,
        () => undefined,
      );
      return solveCoupledCasesInRust(
        fem,
        inputs,
        mapCases(cases, loadsUnder),
        "incomplete-cholesky",
        undefined,
        neverAsk,
        log,
      );
    },
  },
  "a thin body as a shell": {
    loads: pushes(thinPlate),
    solve: solveAutoShell(thinPlate.alone, "pure"),
  },
  "a thin body as a shell on solids": {
    loads: pushes(thinPlate),
    solve: solveAutoShell(thinPlate.onBlocks, "coupled"),
  },
  "2D": {
    loads: [plate(0, [0, -1000]), plate(4, [2500, 0]), plate(2, [0, 700])],
    solve: (cases, log) =>
      solvePlaneCasesInRust(
        fem,
        cases.loads(0),
        cases,
        undefined,
        neverAsk,
        log,
      ),
  },
};

const ASSEMBLED = /stiffness entries assembled/;
const PREPARED = /preconditioner ready|\] preconditioner:/;

describe("a static solve under several load cases", () => {
  for (const [name, { loads, solve, assembled = 1 }] of Object.entries(PATHS))
    test(`${name}: each case has the result of its own solve`, async () => {
      const lines = [];
      const cases = casesOf(loads);
      const together = await solve(cases, (line) => lines.push(line));
      const alone = [];
      for (const each of loads)
        alone.push(...(await solve(oneCase(each), () => undefined)));
      expect(together).toEqual(alone);
      expect(together[0].displacements.some((u) => u !== 0)).toBe(true);
      expect(together[0].displacements).not.toEqual(together[1].displacements);
      expect(cases.begun).toEqual(loads.map((_, index) => index));
      const count = (what) => lines.filter((line) => what.test(line)).length;
      expect(count(ASSEMBLED)).toBe(assembled);
      expect(count(PREPARED)).toBeLessThanOrEqual(1);
    });

  test("a case whose load cannot act is named, and the solve ends there", async () => {
    const [first] = pushes(solid);
    const nowhere = nodal([{ nodeId: 9999, dof: 0, value: 1 }]);
    const cases = casesOf([first, nowhere, first]);
    await expect(solveSolid({})(cases, () => undefined)).rejects.toThrow(
      "case 1: ",
    );
    expect(cases.begun).toEqual([0]);
  });

  test("a load cannot follow one that has not converged", () => {
    const model = createPlaneModel(fem, plate(4, [2500, 0]));
    try {
      model.assemble();
      const run = model.startSolve(1e-10);
      expect(() => run.nextLoad(model.loadCaseForces(0))).toThrow();
      while (!run.advance(100));
      run.nextLoad(model.loadCaseForces(0)).free();
      expect(run.iterations).toBe(0);
      run.free();
    } finally {
      model.free();
    }
  });
});

describe("a 2D model with several load cases", () => {
  test("reads each by its number and refuses one it has not", () => {
    const model = createPlaneModel(fem, plate(4, [2500, 0]));
    try {
      model.checkLoadCase(0);
      expect(() => model.checkLoadCase(1)).toThrow("no load case 1");
      const own = model.loadCaseForces(0);
      model.closeLoadCase(1);
      expect(model.loadCaseForces(0)).toEqual(own);
      // Closing the case took its loads: what follows is not a case yet.
      expect(() => model.loadCaseForces(1)).toThrow("no load case 1");
    } finally {
      model.free();
    }
  });
});
