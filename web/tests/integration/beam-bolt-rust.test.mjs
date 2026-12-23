// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A beam bolt through an open slot, tied to the slot's bottom by a coupling
// whose reference point is the bolt's own node there (KOF-658), through the
// path the solver worker takes: a store payload with CBEAM elements and the
// coupling, built by buildCoupledEngineInputs and solved by
// solveCoupledInRust. The physics is checked in Rust
// (crates/kofem-fem/tests/beam_interior_coupling.rs, the same pin and
// plate); here, that the payload reaches it whole: the bolt counts as held,
// its end-face loads reach its end nodes, and the plate's support carries
// them.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  buildCoupledEngineInputs,
  coupledSupportOwners,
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
// The plate: 8 mm thick along the bolt (x), 24 mm wide, 20 mm tall, in 2 mm
// cubes; the slot open to the top, y from 8 to 16 mm, z from 10 mm up.
const CELL = 2;
const CELLS = [4, 12, 10];
const SLOT_Y = [4, 8];
const SLOT_BOTTOM = 5;
// The bolt: a 6 mm round bar from x = −12 to 20 mm, resting on the slot's
// bottom; its node at x = 4 mm is the coupling's reference point.
const RADIUS = 3;
const BOLT = [-12, 20];
const END_FORCE = 1000;
// A circle (Roark's Formulas for Stress and Strain, table A.1), with Cowper's
// shear coefficient 6(1 + ν)/(7 + 6ν).
const AREA = Math.PI * RADIUS ** 2;
const SECOND = (Math.PI * RADIUS ** 4) / 4;
const SHEAR = ((6 * 1.3) / (7 + 6 * 0.3)) * AREA;
const SECTION = {
  area: AREA,
  iy: SECOND,
  iz: SECOND,
  iyz: 0,
  torsionConstant: 2 * SECOND,
  shearAreas: [SHEAR, SHEAR],
  sectionY: [0, 1, 0],
};

function boltInSlot(kind) {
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
  const inSlot = (j, k) => j >= SLOT_Y[0] && j < SLOT_Y[1] && k >= SLOT_BOTTOM;
  for (let i = 0; i < CELLS[0]; i++)
    for (let j = 0; j < CELLS[1]; j++)
      for (let k = 0; k < CELLS[2]; k++) {
        if (inSlot(j, k)) continue;
        const corner = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) =>
          node(
            CELL * (i + (bits & 1)),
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
  const plateNodes = nodes.length;
  const axis = [
    (CELL * (SLOT_Y[0] + SLOT_Y[1])) / 2,
    CELL * SLOT_BOTTOM + RADIUS,
  ];
  const bolt = [];
  for (let x = BOLT[0]; x <= BOLT[1]; x += CELL) {
    const id = nodes.length + 1;
    nodes.push({ id, x, y: axis[0], z: axis[1] });
    bolt.push(id);
  }
  for (let k = 0; k + 1 < bolt.length; k++)
    elements.push({
      id: elements.length + 1,
      type: "CBEAM",
      nodeIds: [bolt[k], bolt[k + 1]],
      propertyId: 2,
    });
  const plate = nodes.slice(0, plateNodes);
  const slotBottom = plate
    .filter(
      (n) =>
        n.z === CELL * SLOT_BOTTOM &&
        n.y >= CELL * SLOT_Y[0] &&
        n.y <= CELL * SLOT_Y[1],
    )
    .map((n) => n.id);
  const reference = bolt[(4 - BOLT[0]) / CELL];
  const ends = [bolt[0], bolt.at(-1)];
  const model = {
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
    constraints: plate
      .filter((n) => n.z === 0)
      .flatMap((n) =>
        [0, 1, 2].map((dof) => ({ nodeId: n.id, dof, group: 0 })),
      ),
    loads: [],
    surfaceLoads: ends.map((end) => ({
      type: "force",
      faces: [[end]],
      force: [0, 0, -END_FORCE],
    })),
    couplings: [
      {
        name: "Bolt",
        kind,
        dofs: [0, 1, 2, 3, 4, 5],
        refNodeId: reference,
        faces: [{ nodeIds: slotBottom }],
      },
    ],
    beamJoints: [],
  };
  return { model, reference, ends, slotBottom };
}

async function solve(model) {
  const inputs = buildCoupledEngineInputs(model, silent);
  const result = await solveCoupledInRust(
    fem,
    inputs,
    "amg",
    undefined,
    neverAsk,
    silent,
    coupledSupportOwners(model, inputs.model),
  );
  return { inputs, result };
}

for (const kind of ["distributing", "kinematic"]) {
  describe(`A beam bolt through an open slot, tied to its bottom by a ${kind} coupling at the bolt's node`, () => {
    const { model, ends, reference } = boltInSlot(kind);
    let solved = null;
    beforeAll(async () => {
      solved = await solve(model);
    });

    test("routes to the coupled solve, and the coupling holds the bolt", () => {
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

    test("the plate's support carries both end loads, with no moment about the bolt's node", () => {
      const [support] = solved.result.reactions.supports;
      expect(support.force[0]).toBeCloseTo(0, 6);
      expect(support.force[1]).toBeCloseTo(0, 6);
      expect(Math.abs(support.force[2] - 2 * END_FORCE)).toBeLessThan(
        1e-6 * END_FORCE,
      );
      // The two end loads are symmetric about x = 4 mm, the bolt's node, so
      // their moment about the support's centroid is that of 2F at x = 4.
      const at = model.nodes[reference - 1];
      const arm = [at.x, at.y, at.z].map(
        (value, axis) => value - support.centroid[axis],
      );
      const load = -2 * END_FORCE;
      const lever = [arm[1] * load, -arm[0] * load, 0];
      for (let axis = 0; axis < 3; axis++)
        expect(Math.abs(support.moment[axis] + lever[axis])).toBeLessThan(
          1e-6 * 2 * END_FORCE * 40,
        );
    });

    test("the bolt sinks at both ends alike, more than at its node", () => {
      const { inputs, result } = solved;
      const sink = (nodeId) => {
        const pool = inputs.model.poolOfVertex.get(nodeId - 1);
        return result.displacements[3 * pool + 2];
      };
      const [first, last] = ends.map(sink);
      expect(first).toBeLessThan(0);
      // Alike up to the plate mesh, whose Kuhn split is not mirror-symmetric
      // about x = 4 mm.
      expect(Math.abs(first - last)).toBeLessThan(1e-2 * Math.abs(first));
      expect(first).toBeLessThan(sink(reference));
    });
  });
}
