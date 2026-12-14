// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A moment on a face, through the app (KOF-626): the store hands a face
// moment to the solve as a surface load over the face's element faces, and
// the Rust module spreads it by the area each node carries
// (crates/kofem-fem/src/moment_load.rs). The issue's block: 200 × 20 × 20 mm
// of steel, clamped at x = 0, Mz = 1e5 N·mm on the x = 200 end, whose face
// has corner, edge and inner nodes. The hand calculation σ = M·y / I gives
// 75 MPa at the outer fibres everywhere along the beam.

import { beforeAll, describe, expect, test } from "bun:test";
import { buildVertexIndexer } from "../../src/lib/solveMeshPacking.ts";
import { solveSolidInRust } from "../../src/lib/solve/amg.ts";
import { distributeSurfaceLoad } from "../../src/lib/solveLoads.ts";
import {
  rebuildLoads,
  rebuildSurfaceLoads,
} from "../../src/store/boundaryRebuild.ts";
import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";
import { loadFem } from "../support/wasm.mjs";

const [LENGTH, DEPTH, WIDTH] = [200, 20, 20];
const CELLS = [20, 4, 4];
const MOMENT_Z = 1e5;
// Node ids start away from vertex indices, as in saved analyses.
const ID = 1001;
const INERTIA = (WIDTH * DEPTH ** 3) / 12;

const neverAsk = () => {
  throw new Error("the continuation prompt must not appear");
};

function blockModel() {
  const block = boxHexMesh(LENGTH, DEPTH, WIDTH, ...CELLS);
  const nodes = block.vertices.map(([x, y, z], vertex) => ({
    id: vertex + ID,
    x,
    y,
    z,
  }));
  const elements = block.hexahedra.map((hex, index) => ({
    id: index + 1,
    type: "CHEXA",
    nodeIds: hex.map((vertex) => vertex + ID),
    propertyId: 1,
  }));
  const endNodes = nodes
    .filter((node) => Math.abs(node.x - LENGTH) < 1e-9)
    .map((node) => node.id);
  const loadGroups = [
    {
      id: 1,
      name: "End moment",
      kind: "moment",
      dof: 5,
      totalForce: MOMENT_Z,
      components: [0, 0, MOMENT_Z],
      faces: [{ id: 1, label: "Face 1", nodeIds: endNodes, geometry: "face" }],
    },
  ];
  const constraints = nodes
    .filter((node) => Math.abs(node.x) < 1e-9)
    .flatMap((node) => [0, 1, 2].map((dof) => ({ nodeId: node.id, dof })));
  return {
    nodes,
    elements,
    loadGroups,
    materials: [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
    ],
    properties: [{ id: 1, materialId: 1 }],
    constraints,
    loads: rebuildLoads(loadGroups),
    surfaceLoads: rebuildSurfaceLoads(loadGroups, elements),
  };
}

describe("a moment on a solid face", () => {
  const model = blockModel();

  test("reaches the solve as a moment over the face's element faces", () => {
    expect(model.loads).toEqual([]);
    expect(model.surfaceLoads).toHaveLength(1);
    const [load] = model.surfaceLoads;
    expect(load.type).toBe("moment");
    expect(load.moment).toEqual([0, 0, MOMENT_Z]);
    expect(load.name).toBe("End moment");
    expect(load.unmatchedSelections).toBe(0);
    // The 4 × 4 quadrilaterals of the end face.
    expect(load.faces).toHaveLength(16);
    expect(load.faces.every((face) => face.length === 4)).toBe(true);
  });

  describe("stress at the loaded end against σ = M·y / I", () => {
    let fem = null;
    beforeAll(async () => {
      fem = await loadFem();
    });

    // 27-node hexahedra hold pure bending exactly, so each element's centre
    // stress is the hand calculation at its centre's fibre, at the loaded
    // end as everywhere else along the beam.
    test("every element at the loaded end matches the hand calculation", async () => {
      const vid = buildVertexIndexer(model.nodes);
      const { vonMises } = await solveSolidInRust(
        fem,
        model,
        2,
        "amg",
        vid,
        vid,
        undefined,
        neverAsk,
        () => undefined,
      );
      const xOf = new Map(model.nodes.map((node) => [node.id, node]));
      let worst = 0;
      let peak = 0;
      model.elements.forEach((element, index) => {
        const corners = element.nodeIds.map((id) => xOf.get(id));
        const atEnd = corners.some((node) => Math.abs(node.x - LENGTH) < 1e-9);
        if (!atEnd) return;
        const centreY = corners.reduce((sum, node) => sum + node.y, 0) / 8;
        const expected = (MOMENT_Z * Math.abs(centreY - DEPTH / 2)) / INERTIA;
        worst = Math.max(worst, Math.abs(vonMises[index] - expected));
        peak = Math.max(peak, vonMises[index]);
      });
      // The outer elements' centres sit at y = ±7.5 mm: 56.25 MPa.
      expect(
        worst,
        `loaded-end von Mises off the hand calculation by ${worst} MPa (peak ${peak} MPa)`,
      ).toBeLessThan(0.01 * 56.25);
    });
  });
});

// The shell and the linear coupled solve distribute surface loads here, in
// TypeScript, and the moment through the Rust module.
describe("a moment on shell facets", () => {
  let fem = null;
  beforeAll(async () => {
    fem = await loadFem();
  });

  // A 2 × 2 grid of unit squares in z = 0, each split along a diagonal.
  const position = (id) => [(id - 1) % 3, Math.floor((id - 1) / 3), 0];
  const facets = [];
  for (let row = 0; row < 2; row++)
    for (let column = 0; column < 2; column++) {
      const base = 1 + 3 * row + column;
      facets.push([base, base + 1, base + 4], [base, base + 4, base + 3]);
    }

  function distribute(faces, moment) {
    const loads = new Map();
    const at = (id) => {
      if (!loads.has(id))
        loads.set(id, { force: [0, 0, 0], moment: [0, 0, 0] });
      return loads.get(id);
    };
    distributeSurfaceLoad(
      { type: "moment", faces, moment, name: "Twist" },
      position,
      at,
      facets,
    );
    return loads;
  }

  function resultants(loads) {
    const force = [0, 0, 0];
    const moment = [0, 0, 0];
    for (const [id, load] of loads) {
      const [x, y, z] = position(id);
      const [fx, fy, fz] = load.force;
      for (let axis = 0; axis < 3; axis++) {
        force[axis] += load.force[axis];
        moment[axis] += load.moment[axis];
      }
      moment[0] += y * fz - z * fy;
      moment[1] += z * fx - x * fz;
      moment[2] += x * fy - y * fx;
    }
    return { force, moment };
  }

  test("holds the total moment and zero net force", () => {
    expect(fem).not.toBeNull();
    const applied = [3, -2, 6];
    const { force, moment } = resultants(distribute(facets, applied));
    for (let axis = 0; axis < 3; axis++) {
      expect(Math.abs(force[axis])).toBeLessThan(1e-12);
      expect(Math.abs(moment[axis] - applied[axis])).toBeLessThan(1e-12);
    }
  });

  test("gives a corner less force per unit of lever arm than an edge node", () => {
    const loads = distribute(facets, [0, 0, 6]);
    const perArm = (id) => {
      const [x, y] = position(id);
      const arm = Math.hypot(x - 1, y - 1);
      return Math.hypot(...loads.get(id).force) / arm;
    };
    // Node 9 is the corner (2, 2), node 6 the edge node (2, 1).
    expect(perArm(9)).toBeLessThan(perArm(6));
  });

  test("puts a twist about an edge it lies along on the nodes' rotations", () => {
    // The edge y = 0 of the grid, along x: a twist about x has no lever arm.
    const loads = distribute(
      [
        [1, 2],
        [2, 3],
      ],
      [8, 0, 0],
    );
    expect(loads.get(1).moment[0]).toBeCloseTo(2, 12);
    expect(loads.get(2).moment[0]).toBeCloseTo(4, 12);
    expect(loads.get(3).moment[0]).toBeCloseTo(2, 12);
    for (const load of loads.values())
      expect(Math.hypot(...load.force)).toBeLessThan(1e-12);
  });
});
