// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a Shell body shows on its solid (KOF-637). The body is solved on its
// mid-surface, and crates/kofem-shellize/src/result_map.rs carries the result
// to the solid's nodes and elements: a node moves with the nearest
// mid-surface node and turns with it, so the two faces of a bent wall slide
// apart by θ·t. Both solve-time paths share it: the pure shell and the shell
// coupled to solids.

import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { prepareAutoShellSolve } from "../../src/lib/solve/autoShell.ts";
import { solveCoupledInRust } from "../../src/lib/solve/coupledRust.ts";
import { solveShellInRust } from "../../src/lib/solve/shellRust.ts";
import {
  cantileverPlate,
  PLATE,
  TIP_DEFLECTION,
  TIP_SLOPE,
} from "../support/cantilever-plate.mjs";
import { ShellResultMap } from "../../src/wasm/fem/kofem_wasm.js";
import { plateOnBlocks } from "../support/plate-on-blocks.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const silent = () => undefined;
const neverAsk = () => {
  throw new Error("the CG budget ran out — no continuation in this test");
};
const relative = (value, reference) =>
  Math.abs(value - reference) / Math.abs(reference);

describe("a cantilever plate solved as a pure shell", () => {
  const model = cantileverPlate();
  let fields = null;
  beforeAll(async () => {
    const auto = prepareAutoShellSolve(model, new Set([1]), silent);
    if (auto.kind !== "pure") throw new Error(`took the ${auto.kind} path`);
    const result = await solveShellInRust(
      fem,
      auto.solve,
      undefined,
      neverAsk,
      silent,
    );
    fields = auto.solve.mapResult(result);
  });
  // Component `axis` of every tip node on the face z = side·t/2.
  const tip = (side, axis) =>
    model.nodes.flatMap((node, i) =>
      node.x === PLATE.length && node.z === (side * PLATE.thickness) / 2
        ? [fields.displacements[3 * i + axis]]
        : [],
    );

  test("both faces move down by F·L³/(3·E·I) at the tip", () => {
    for (const w of [...tip(1, 2), ...tip(-1, 2)])
      expect(relative(w, -TIP_DEFLECTION)).toBeLessThan(0.005);
  });

  test("the top face moves out by θ·t/2 and the bottom face in", () => {
    const slide = (TIP_SLOPE * PLATE.thickness) / 2;
    for (const u of tip(1, 0)) expect(relative(u, slide)).toBeLessThan(0.005);
    for (const u of tip(-1, 0)) expect(relative(u, -slide)).toBeLessThan(0.005);
  });
});

describe("a plate coupled to solid blocks", () => {
  const { tip, ...data } = plateOnBlocks();
  const steel = {
    id: 1,
    name: "steel",
    young: 210000,
    poisson: 0.3,
    density: 7.85e-9,
  };
  const model = {
    ...data,
    materials: [steel],
    properties: [1, 2, 3].map((id) => ({
      id,
      materialId: 1,
      discretization: id === 1 ? "shell" : "solid",
    })),
  };
  let solve = null;
  let result = null;
  let fields = null;
  beforeAll(async () => {
    const auto = prepareAutoShellSolve(model, new Set([1]), silent);
    if (auto.kind !== "coupled") throw new Error(`took the ${auto.kind} path`);
    solve = auto.solve;
    result = await solveCoupledInRust(
      fem,
      solve,
      "incomplete-cholesky",
      undefined,
      neverAsk,
      silent,
    );
    fields = solve.mapResult(result);
  });
  const indexAt = (x, y, z) =>
    model.nodes.findIndex(
      (n) => Math.hypot(n.x - x, n.y - y, n.z - z) < 1e-9 && n.z >= 0,
    );
  // The pool node of the plate's mid-surface z = 0.25 at (x, y).
  const poolAt = (x, y) => {
    const { vertices } = solve.mesh;
    for (let i = 0; i < vertices.length / 3; i++)
      if (
        Math.hypot(
          vertices[3 * i] - x,
          vertices[3 * i + 1] - y,
          vertices[3 * i + 2] - 0.25,
        ) < 1e-9
      )
        return i;
    throw new Error(`no mid-surface node at (${x}, ${y})`);
  };

  test("each face of the plate adds θ × (±t/2) to its mid-surface node", () => {
    for (const nodeId of tip) {
      const { x, y } = model.nodes[nodeId - 1];
      const pool = poolAt(x, y);
      const [u, v, w] = result.displacements.subarray(3 * pool, 3 * pool + 3);
      const [turnX, turnY] = result.rotations.subarray(3 * pool);
      expect(Math.abs(turnY)).toBeGreaterThan(1e-3);
      for (const [z, arm] of [
        [0.5, 0.25],
        [0, -0.25],
      ]) {
        const i = indexAt(x, y, z);
        const shown = fields.displacements.subarray(3 * i, 3 * i + 3);
        expect(shown[0]).toBeCloseTo(u + turnY * arm, 12);
        expect(shown[1]).toBeCloseTo(v - turnX * arm, 12);
        expect(shown[2]).toBeCloseTo(w, 12);
      }
    }
  });

  test("a node of a solid body shows its own solved displacement", () => {
    const at = (x, y, z) => `${x},${y},${z}`;
    const { vertices } = solve.mesh;
    const poolOf = new Map();
    for (let p = 0; p < vertices.length / 3; p++)
      poolOf.set(at(...vertices.subarray(3 * p, 3 * p + 3)), p);
    const below = model.nodes.flatMap((node, i) =>
      node.z < -1 ? [[i, poolOf.get(at(node.x, node.y, node.z))]] : [],
    );
    expect(below.length).toBe(100);
    for (const [i, p] of below)
      expect(fields.displacements.subarray(3 * i, 3 * i + 3)).toEqual(
        result.displacements.subarray(3 * p, 3 * p + 3),
      );
  });

  test("a reference point that is a node of the solid moves as the point", () => {
    const base = model.nodes.filter((node) => node.z === -16);
    const [point, ...held] = base.map((node) => node.id);
    const auto = prepareAutoShellSolve(
      {
        ...model,
        couplings: [
          {
            name: "Base",
            kind: "kinematic",
            dofs: [0, 1, 2, 3, 4, 5],
            refNodeId: point,
            faces: [{ nodeIds: held }],
          },
        ],
      },
      new Set([1]),
      silent,
    );
    const { vertices, tets, triangles } = auto.solve.mesh;
    const shown = auto.solve.mapResult({
      displacements: Float64Array.from(vertices, (_, dof) => dof),
      rotations: new Float64Array(vertices.length),
      von_mises_tets: new Float64Array(tets.length / 4),
      von_mises_tris: new Float64Array(triangles.length / 3),
    }).displacements;
    auto.solve.release();
    // The reference points are the last nodes of the solved model.
    const i = model.nodes.findIndex((node) => node.id === point);
    expect(shown[3 * i]).toBe(vertices.length - 3);
  });
});

describe("a model refused after its result map is built", () => {
  const edgeLoad = (from, to) => ({
    surfaceLoads: [
      { name: "Edge", type: "force", faces: [[from, to]], force: [0, 0, -1] },
    ],
  });
  const plate = cantileverPlate();
  const blocks = plateOnBlocks();
  const [from, to] = plate.loads.map((load) => load.nodeId);
  for (const [path, model] of [
    ["pure shell", { ...plate, ...edgeLoad(from, to) }],
    [
      "coupled",
      {
        ...blocks,
        materials: plate.materials,
        properties: [1, 2, 3].map((id) => ({
          id,
          materialId: 1,
          discretization: id === 1 ? "shell" : "solid",
        })),
        ...edgeLoad(blocks.tip[0], blocks.tip[1]),
      },
    ],
  ])
    test(`frees the map, ${path}`, () => {
      const free = spyOn(ShellResultMap.prototype, "free");
      try {
        expect(() =>
          prepareAutoShellSolve(model, new Set([1]), silent),
        ).toThrow(/Edge/);
        expect(free).toHaveBeenCalledTimes(1);
      } finally {
        free.mockRestore();
      }
    });
});
