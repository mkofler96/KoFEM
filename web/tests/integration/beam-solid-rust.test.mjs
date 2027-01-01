// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A beam joined to a solid in the coupled solve (KOF-550), through the path
// the solver worker takes: a store payload with CBEAM elements and a beam
// joint, built by buildCoupledEngineInputs and solved by solveCoupledInRust
// in the Rust module's MixedModel. The physics is checked in Rust
// (crates/kofem-fem/tests/beam_solid.rs); here, that the payload reaches it
// whole: the joint, a load and a clamp on a beam end face, the reactions,
// the rigid-body check, and the refusals.
//
// The model is the 10 × 10 × 100 mm cantilever of the Rust test on linear
// tetrahedra, as the app meshes it: 15 mm of solid and 85 mm of beam.

import { beforeAll, describe, expect, test } from "bun:test";
import { beamEndFaces } from "../../src/lib/solve/beams.ts";
import {
  buildCoupledEngineInputs,
  coupledSupportOwners,
  mapMixedResult,
} from "../../src/lib/solve/coupled.ts";
import { solveCoupledInRust } from "../../src/lib/solve/coupledRust.ts";
import { routeSolve } from "../../src/lib/solve/route.ts";
import {
  coupledRigidBodyInput,
  unheldBodiesMessage,
} from "../../src/lib/solve/rigidBody.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const silent = () => undefined;
const neverAsk = () => {
  throw new Error("the CG budget ran out — no continuation in this test");
};

const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];
const SIDE = 10;
const CELL = 2.5;
const SOLID = 15;
const LENGTH = 100;
const BEAM_ELEMENTS = 17;
const near = (a, b) => Math.abs(a - b) < 1e-9;

// The 10 × 10 section: A, I = a⁴/12, J = 0.1406·a⁴ (Timoshenko & Goodier,
// Theory of Elasticity, §109), shear areas 5/6·A.
const SECTION = {
  area: 100,
  iy: 10_000 / 12,
  iz: 10_000 / 12,
  iyz: 0,
  torsionConstant: 0.140_577 * 10_000,
  shearAreas: [500 / 6, 500 / 6],
  sectionY: [0, 1, 0],
};

// A solid of `SOLID` mm from x = `solidAt` and a beam over [from, to] on the
// line y = z = 5 + offset, the end that meets the solid joined to its face.
function beamSolid({ solidAt, beam, offset = 0 }) {
  const nodes = [];
  const elements = [];
  const index = new Map();
  const node = (x, y, z) => {
    const key = `${x},${y},${z}`;
    let id = index.get(key);
    if (id === undefined) {
      id = nodes.length + 1;
      index.set(key, id);
      nodes.push({ id, x, y, z });
    }
    return id;
  };
  const cells = SOLID / CELL;
  const across = SIDE / CELL;
  for (let i = 0; i < cells; i++)
    for (let j = 0; j < across; j++)
      for (let k = 0; k < across; k++) {
        const corner = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) =>
          node(
            solidAt + CELL * (i + (bits & 1)),
            CELL * (j + ((bits >> 1) & 1)),
            CELL * (k + ((bits >> 2) & 1)),
          ),
        );
        for (const tet of KUHN)
          elements.push({
            id: elements.length + 1,
            type: "CTETRA",
            nodeIds: tet.map((c) => corner[c]),
            propertyId: 1,
          });
      }
  const beamNodes = [];
  for (let step = 0; step <= BEAM_ELEMENTS; step++) {
    const id = nodes.length + 1;
    nodes.push({
      id,
      x: beam[0] + ((beam[1] - beam[0]) * step) / BEAM_ELEMENTS,
      y: SIDE / 2 + offset,
      z: SIDE / 2,
    });
    beamNodes.push(id);
  }
  for (let step = 0; step < BEAM_ELEMENTS; step++)
    elements.push({
      id: elements.length + 1,
      type: "CBEAM",
      nodeIds: [beamNodes[step], beamNodes[step + 1]],
      propertyId: 2,
    });
  const solidOn = (x) =>
    nodes
      .filter((n) => !beamNodes.includes(n.id) && near(n.x, x))
      .map((n) => n.id);
  const trianglesOn = (x) => {
    const on = new Set(solidOn(x));
    return elements
      .filter((e) => e.type === "CTETRA")
      .map((e) => e.nodeIds.filter((id) => on.has(id)))
      .filter((corners) => corners.length === 3);
  };
  const beamAtSolidEnd = near(beam[0], solidAt + SOLID);
  const joint = beamAtSolidEnd
    ? { endNodeId: beamNodes[0], faceTriangles: trianglesOn(solidAt + SOLID) }
    : { endNodeId: beamNodes.at(-1), faceTriangles: trianglesOn(solidAt) };
  return {
    model: {
      kind: "volume",
      nodes,
      elements,
      materials: [
        {
          id: 1,
          name: "Steel",
          young: 210_000,
          poisson: 0.3,
          density: 7.85e-9,
          law: "linearElastic",
        },
      ],
      properties: [
        { id: 1, materialId: 1, discretization: "solid" },
        { id: 2, materialId: 1, discretization: "beam", beam: SECTION },
      ],
      constraints: [],
      loads: [],
      surfaceLoads: [],
      beamJoints: [joint],
    },
    beamNodes,
    solidOn,
  };
}

// Solid 0..15 mm clamped at x = 0, beam 15..100 mm.
function cantilever(offset = 0) {
  const built = beamSolid({ solidAt: 0, beam: [SOLID, LENGTH], offset });
  built.model.constraints = built
    .solidOn(0)
    .flatMap((nodeId) => [0, 1, 2].map((dof) => ({ nodeId, dof, group: 0 })));
  return built;
}

async function solve(model) {
  const inputs = buildCoupledEngineInputs(model, silent);
  const log = [];
  const result = await solveCoupledInRust(
    fem,
    inputs,
    "amg",
    undefined,
    neverAsk,
    (line) => log.push(line),
    coupledSupportOwners(model, inputs.model),
  );
  return {
    inputs,
    result,
    log,
    mapped: mapMixedResult(model, inputs.model, result),
  };
}

const TIP_FORCE = [20, 100, -50];
const TIP_MOMENT = [10_000, 0, 0];

// Σ R + F = 0 and the moments about the support's centroid c:
// M_R + (x − c) × F + M = 0, x where the load acts.
function expectBalanced(reaction, at, force, moment) {
  const scale = Math.hypot(...force);
  for (let axis = 0; axis < 3; axis++)
    expect(Math.abs(reaction.force[axis] + force[axis])).toBeLessThan(
      1e-6 * scale,
    );
  const arm = at.map((value, axis) => value - reaction.centroid[axis]);
  const lever = [
    arm[1] * force[2] - arm[2] * force[1],
    arm[2] * force[0] - arm[0] * force[2],
    arm[0] * force[1] - arm[1] * force[0],
  ];
  for (let axis = 0; axis < 3; axis++)
    expect(
      Math.abs(reaction.moment[axis] + lever[axis] + moment[axis]),
    ).toBeLessThan(1e-6 * (LENGTH * scale + Math.hypot(...moment)));
}

describe("A beam joined to a solid, loaded on its end face", () => {
  const { model, beamNodes } = cantilever();
  const tip = beamNodes.at(-1);
  model.surfaceLoads = [{ type: "force", faces: [[tip]], force: TIP_FORCE }];
  model.loads = TIP_MOMENT.map((value, axis) => ({
    nodeId: tip,
    dof: 3 + axis,
    value,
  })).filter((load) => load.value !== 0);
  let solved = null;
  beforeAll(async () => {
    solved = await solve(model);
  });

  test("routes to the coupled solve and is held by its clamp", () => {
    expect(routeSolve(model)).toEqual({ path: "coupled" });
    const inputs = buildCoupledEngineInputs(model, silent);
    expect(
      unheldBodiesMessage(
        fem,
        coupledRigidBodyInput(model, inputs),
        model.properties,
      ),
    ).toBeNull();
  });

  test("the end face's force is the force at the end node", () => {
    const { inputs } = solved;
    const pool = inputs.model.poolOfVertex.get(tip - 1);
    const at = new Map();
    inputs.bcs.load_dofs.forEach((dof, k) =>
      at.set(dof, (at.get(dof) ?? 0) + inputs.bcs.load_vals[k]),
    );
    for (let axis = 0; axis < 3; axis++)
      expect(at.get(6 * pool + axis)).toBe(TIP_FORCE[axis]);
    expect(at.get(6 * pool + 3)).toBe(TIP_MOMENT[0]);
  });

  test("the clamp's reaction balances the tip load in force and moment", () => {
    const [clamp] = solved.result.reactions.supports;
    const tipNode = model.nodes[tip - 1];
    expectBalanced(
      clamp,
      [tipNode.x, tipNode.y, tipNode.z],
      TIP_FORCE,
      TIP_MOMENT,
    );
  });

  test("the beam moves with the solid and bends the right way", () => {
    const { displacements, vonMises } = solved.mapped;
    const deflection = displacements[3 * (tip - 1) + 1];
    // F L³/(3EI) of the beam alone, as a lower bound.
    const bending = (100 * LENGTH ** 3) / (3 * 210_000 * SECTION.iy);
    expect(deflection).toBeGreaterThan(0.9 * bending);
    expect(deflection).toBeLessThan(1.2 * bending);
    model.elements.forEach((element, index) =>
      expect(Number.isNaN(vonMises[index])).toBe(element.type === "CBEAM"),
    );
  });
});

test("a beam's two ends are its end faces, with the section's area and the outward axis", () => {
  const { model, beamNodes } = cantilever();
  const positionOf = (nodeId) => {
    const node = model.nodes[nodeId - 1];
    return [node.x, node.y, node.z];
  };
  const ends = beamEndFaces(model.elements, model.properties, positionOf);
  expect([...ends.keys()].sort((a, b) => a - b)).toEqual([
    beamNodes[0],
    beamNodes.at(-1),
  ]);
  expect(ends.get(beamNodes.at(-1))).toEqual({
    area: SECTION.area,
    outward: [1, 0, 0],
  });
  expect(ends.get(beamNodes[0])).toEqual({
    area: SECTION.area,
    outward: [-1, 0, 0],
  });
});

test("a clamp on a beam end face holds all six DOFs of its end node", async () => {
  // The beam at the clamp, 0..85 mm, and the solid at the tip.
  const built = beamSolid({
    solidAt: LENGTH - SOLID,
    beam: [0, LENGTH - SOLID],
  });
  const { model, beamNodes, solidOn } = built;
  const end = beamNodes[0];
  model.constraints = [0, 1, 2].map((dof) => ({ nodeId: end, dof, group: 0 }));
  const tipFace = solidOn(LENGTH);
  model.loads = tipFace.flatMap((nodeId) =>
    [0, 1, 2].map((dof) => ({
      nodeId,
      dof,
      value: TIP_FORCE[dof] / tipFace.length,
    })),
  );
  const { inputs, result } = await solve(model);
  const pool = inputs.model.poolOfVertex.get(end - 1);
  const fixed = new Set(inputs.bcs.fixed_dofs);
  for (let dof = 0; dof < 6; dof++)
    expect(fixed.has(6 * pool + dof)).toBe(true);
  for (let axis = 0; axis < 3; axis++)
    expect(result.displacements[3 * pool + axis]).toBe(0);
  const [clamp] = result.reactions.supports;
  expectBalanced(clamp, [LENGTH, SIDE / 2, SIDE / 2], TIP_FORCE, [0, 0, 0]);
  // The clamp takes the bending moment F·L at the beam's end node.
  expect(Math.abs(clamp.moment[2])).toBeGreaterThan(0.9 * 100 * LENGTH);
});

test("a beam end off the centroid of the solid face is refused", async () => {
  const { model, beamNodes } = cantilever(0.5);
  model.loads = [{ nodeId: beamNodes.at(-1), dof: 1, value: 100 }];
  await expect(solve(model)).rejects.toThrow(/off the beam axis/);
});

// The same cantilever on quadratic tetrahedra (KOF-553): the app builds the
// Rust mixed model at the model's element order, and the solid's edge nodes
// follow its clamp and the beam joint in Rust (coupled_static.rs).
// Timoshenko's tip deflection of the 100 mm cantilever, F L³/(3EI) +
// F L/(κGA) with κ = 5/6 (Timoshenko & Gere, Mechanics of Materials, §9.11),
// is the reference: a 15 mm solid root of quadratic tetrahedra bends as the
// beam does, where linear tetrahedra are too stiff in bending.
describe("A beam joined to quadratic tetrahedra", () => {
  const SHEAR = 100;
  const young = 210_000;
  const shearModulus = young / (2 * 1.3);
  const timoshenko =
    (SHEAR * LENGTH ** 3) / (3 * young * SECTION.iy) +
    (SHEAR * LENGTH) / ((5 / 6) * shearModulus * SECTION.area);

  function quadratic(model) {
    return { ...model, elementOrder: 2 };
  }

  test("routes to the coupled solve", () => {
    const { model } = cantilever();
    expect(routeSolve(quadratic(model))).toEqual({ path: "coupled" });
  });

  test("the tip deflects as Timoshenko's cantilever, closer than on linear tetrahedra", async () => {
    const tipDeflection = async (order) => {
      const { model, beamNodes } = cantilever();
      const tip = beamNodes.at(-1);
      model.loads = [{ nodeId: tip, dof: 1, value: SHEAR }];
      const { mapped, result } = await solve({ ...model, elementOrder: order });
      const [clamp] = result.reactions.supports;
      const tipNode = model.nodes[tip - 1];
      expectBalanced(
        clamp,
        [tipNode.x, tipNode.y, tipNode.z],
        [0, SHEAR, 0],
        [0, 0, 0],
      );
      // One displacement per store node: the edge nodes stay inside the solve.
      expect(mapped.displacements.length).toBe(3 * model.nodes.length);
      return mapped.displacements[3 * (tip - 1) + 1];
    };
    const linear = await tipDeflection(1);
    const quadraticTip = await tipDeflection(2);
    const error = (value) => Math.abs(value - timoshenko) / timoshenko;
    expect(error(quadraticTip)).toBeLessThan(0.01);
    expect(error(quadraticTip)).toBeLessThan(error(linear));
  });

  test("a force on a solid face reaches the quadratic faces whole", async () => {
    // The beam clamped at x = 0, the solid at the tip loaded on its end face.
    const { model, beamNodes, solidOn } = beamSolid({
      solidAt: LENGTH - SOLID,
      beam: [0, LENGTH - SOLID],
    });
    const end = beamNodes[0];
    model.constraints = [0, 1, 2].map((dof) => ({
      nodeId: end,
      dof,
      group: 0,
    }));
    const tipFace = new Set(solidOn(LENGTH));
    const faces = model.elements
      .filter((element) => element.type === "CTETRA")
      .flatMap((element) =>
        [0, 1, 2, 3]
          .map((skip) => element.nodeIds.filter((_, k) => k !== skip))
          .filter((face) => face.every((nodeId) => tipFace.has(nodeId))),
      );
    model.surfaceLoads = [{ type: "force", faces, force: [0, SHEAR, 0] }];
    const { inputs, result, mapped, log } = await solve(quadratic(model));
    expect(log.some((line) => line.includes("(order 2)"))).toBe(true);
    // Rust integrates the load over the 6-node faces, not the app's corners.
    expect(inputs.poolSurfaceLoads).toHaveLength(1);
    expect(inputs.pointLoads.load_dofs).toHaveLength(0);
    const [clamp] = result.reactions.supports;
    expectBalanced(
      clamp,
      [LENGTH, SIDE / 2, SIDE / 2],
      [0, SHEAR, 0],
      [0, 0, 0],
    );
    const tip = mapped.displacements[3 * ([...tipFace][0] - 1) + 1];
    expect(Math.abs(tip - timoshenko) / timoshenko).toBeLessThan(0.02);
  });

  test("a load on a beam end face is the force at the end node", async () => {
    const { model, beamNodes } = cantilever();
    const tip = beamNodes.at(-1);
    model.surfaceLoads = [
      { type: "force", faces: [[tip]], force: [0, SHEAR, 0] },
    ];
    const { inputs, mapped } = await solve(quadratic(model));
    expect(inputs.poolSurfaceLoads).toHaveLength(0);
    const pool = inputs.model.poolOfVertex.get(tip - 1);
    expect(inputs.pointLoads.load_dofs).toEqual(
      Int32Array.from([6 * pool + 1]),
    );
    expect(inputs.pointLoads.load_vals).toEqual(Float64Array.from([SHEAR]));
    const deflection = mapped.displacements[3 * (tip - 1) + 1];
    expect(Math.abs(deflection - timoshenko) / timoshenko).toBeLessThan(0.01);
  });

  test("one load on a beam end face and a solid face is refused", async () => {
    const { model, beamNodes, solidOn } = cantilever();
    const tip = beamNodes.at(-1);
    const root = solidOn(0);
    const face = model.elements
      .filter((element) => element.type === "CTETRA")
      .flatMap((element) =>
        [0, 1, 2, 3].map((skip) =>
          element.nodeIds.filter((_, k) => k !== skip),
        ),
      )
      .find((candidate) => candidate.every((nodeId) => root.includes(nodeId)));
    model.constraints = [];
    model.loads = [];
    model.surfaceLoads = [
      { type: "force", faces: [[tip], face], force: [0, SHEAR, 0] },
    ];
    await expect(solve(quadratic(model))).rejects.toThrow(
      /beam end face.*solid face/i,
    );
  });
});
