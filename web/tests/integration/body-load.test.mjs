// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Weight and inertia through the app's two solid solves: a block held on one
// face, and one held at a coupling's reference point, hand their whole weight
// to the support, on linear and quadratic tetrahedra.

import { beforeAll, expect, test } from "bun:test";
import { buildVertexIndexer } from "../../src/lib/solveMeshPacking.ts";
import {
  solveCoupledSolidInRust,
  solveSolidInRust,
} from "../../src/lib/solve/amg.ts";
import {
  buildCoupledEngineInputs,
  coupledSupportOwners,
} from "../../src/lib/solve/coupled.ts";
import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";
import { loadFem } from "../support/wasm.mjs";

const [L, W, H] = [40, 20, 10];
const DENSITY = 7.85e-9;
const PULL = [1000, -2000, -9810];
const WEIGHT = PULL.map((b) => DENSITY * L * W * H * b);
// About the origin: the force acts at the centre.
const [cx, cy, cz] = [L / 2, W / 2, H / 2];
const MOMENT = [
  cy * WEIGHT[2] - cz * WEIGHT[1],
  cz * WEIGHT[0] - cx * WEIGHT[2],
  cx * WEIGHT[1] - cy * WEIGHT[0],
];

// A hexahedron as six tetrahedra around its diagonal from corner 0 to 6.
const TETS = [
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
  [0, 5, 1, 6],
];

function block() {
  const mesh = boxHexMesh(L, W, H, 4, 2, 2);
  const tetrahedra = mesh.hexahedra.flatMap((hex) =>
    TETS.map((tet) => tet.map((corner) => hex[corner])),
  );
  const nodes = mesh.vertices.map(([x, y, z], i) => ({ id: i + 1, x, y, z }));
  return {
    kind: "volume",
    nodes,
    elements: tetrahedra.map((tet, i) => ({
      id: i + 1,
      type: "CTETRA",
      nodeIds: tet.map((v) => v + 1),
      propertyId: 1,
    })),
    materials: [
      { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: DENSITY },
    ],
    properties: [{ id: 1, materialId: 1, discretization: "solid" }],
    constraints: [],
    loads: [],
    acceleration: { atOrigin: PULL, gradient: Array(9).fill(0) },
  };
}

const never = () => {
  throw new Error("iteration limit");
};
const close = (actual, expected) =>
  actual.forEach((value, axis) =>
    expect(Math.abs(value - expected[axis])).toBeLessThan(
      1e-4 * Math.hypot(...expected),
    ),
  );

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

for (const order of [1, 2]) {
  test(`a clamped face carries the weight, order ${order}`, async () => {
    const model = block();
    model.constraints = model.nodes
      .filter((n) => n.x === 0)
      .flatMap((n) =>
        [0, 1, 2].map((dof) => ({ nodeId: n.id, dof, group: 0 })),
      );
    const vid = buildVertexIndexer(model.nodes);
    const { reactions } = await solveSolidInRust(
      fem,
      model,
      order,
      "amg",
      vid,
      vid,
      undefined,
      never,
      () => {},
    );
    close(
      reactions.supports[0].force,
      WEIGHT.map((value) => -value),
    );
  });

  test(`a held reference point carries it with its moment, order ${order}`, async () => {
    const model = block();
    const nodeIds = model.nodes.filter((n) => n.x === 0).map((n) => n.id);
    const refNodeId = model.nodes.length + 1;
    model.nodes.push({ id: refNodeId, x: 0, y: 0, z: 0 });
    const dofs = [0, 1, 2, 3, 4, 5];
    model.couplings = [
      {
        name: "Held",
        kind: "kinematic",
        dofs,
        refNodeId,
        faces: [{ nodeIds }],
      },
    ];
    model.constraints = dofs.map((dof) => ({
      nodeId: refNodeId,
      dof,
      group: 0,
    }));
    model.elementOrder = order;
    const inputs = buildCoupledEngineInputs(model, () => {});
    const { reactions } = await solveCoupledSolidInRust(
      fem,
      inputs,
      order,
      "amg",
      undefined,
      never,
      () => {},
      coupledSupportOwners(model, inputs.model),
    );
    const [support] = reactions.supports;
    close(
      support.force,
      WEIGHT.map((value) => -value),
    );
    close(
      support.moment,
      MOMENT.map((value) => -value),
    );
  });
}
