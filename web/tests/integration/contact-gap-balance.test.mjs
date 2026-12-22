// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The support of a contact model carries the whole load (KOF-627). Two
// 10 mm steel blocks along x, a gap between them; block A held on its top
// face (z = 10), which meets its contact face (x = 10) at an edge; block B
// held by nothing but the contact, −1000 N spread over its far end. The
// contact pushes on A's nodes along that edge, which the support also
// holds, so the reaction is K·u − f less the contact force there.
//
// A gap larger than the body that crosses it is refused: a
// small-deformation solve cannot follow the body that far, as the
// large-deformation solve refuses it (crates/kofem-fem/src/loose_body.rs).

import { beforeAll, describe, expect, test } from "bun:test";
import { solveSolidInRust } from "../../src/lib/solve/amg.ts";
import { reactionBalance } from "../../src/lib/solve/reactions.ts";
import { buildVertexIndexer } from "../../src/lib/solveMeshPacking.ts";
import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const SIDE = 10;
const LOAD = 1000;
const OFFSET = 10000;
// A hexahedron as six tetrahedra around its 0–6 diagonal.
const KUHN = [
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
  [0, 5, 1, 6],
];

function blocks(gap) {
  const blockA = boxHexMesh(SIDE, SIDE, SIDE, 4, 4, 4);
  const blockB = boxHexMesh(SIDE, SIDE, SIDE, 5, 5, 5);
  const nodes = [];
  blockA.vertices.forEach((v, i) =>
    nodes.push({ id: i, x: v[0], y: v[1], z: v[2] }),
  );
  blockB.vertices.forEach((v, i) =>
    nodes.push({ id: OFFSET + i, x: v[0] + SIDE + gap, y: v[1], z: v[2] }),
  );
  const elements = [];
  const add = (hex, offset, propertyId) => {
    for (const tet of KUHN)
      elements.push({
        id: elements.length + 1,
        type: "CTETRA",
        nodeIds: tet.map((k) => offset + hex[k]),
        propertyId,
      });
  };
  blockA.hexahedra.forEach((hex) => add(hex, 0, 1));
  blockB.hexahedra.forEach((hex) => add(hex, OFFSET, 2));
  const at = (inB, x) =>
    nodes
      .filter((n) => n.id >= OFFSET === inB && Math.abs(n.x - x) < 1e-9)
      .map((n) => n.id);
  const constraints = nodes
    .filter((n) => n.id < OFFSET && n.z === SIDE)
    .flatMap((n) => [0, 1, 2].map((dof) => ({ nodeId: n.id, dof, group: 0 })));
  const end = at(true, 2 * SIDE + gap);
  return {
    nodes,
    elements,
    materials: [
      {
        id: 1,
        name: "Steel",
        young: 210000,
        poisson: 0.3,
        density: 7.85e-9,
        law: "linearElastic",
      },
    ],
    properties: [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 1 },
    ],
    constraints,
    loads: end.map((nodeId) => ({ nodeId, dof: 0, value: -LOAD / end.length })),
    contacts: [
      {
        name: "Contact 1",
        facesA: [{ nodeIds: at(false, SIDE) }],
        facesB: [{ nodeIds: at(true, SIDE + gap) }],
        finiteSliding: false,
      },
    ],
  };
}

const neverAsk = () => {
  throw new Error("the continuation prompt must not appear");
};

function solve(gap, largeDeformation = null) {
  const model = blocks(gap);
  const vid = buildVertexIndexer(model.nodes);
  return solveSolidInRust(
    fem,
    largeDeformation ? { ...model, largeDeformation } : model,
    1,
    "amg",
    vid,
    vid,
    undefined,
    neverAsk,
    () => undefined,
  );
}

describe("a contact model's support carries the whole load", () => {
  for (const gap of [0, 0.2])
    test(`gap ${gap} mm, small deformation`, async () => {
      const { reactions, contact } = await solve(gap);
      expect(Math.abs(contact.force - LOAD) / LOAD).toBeLessThan(1e-6);
      const [support] = reactions.supports;
      expect(Math.abs(support.force[0] - LOAD) / LOAD).toBeLessThan(1e-6);
      expect(reactionBalance(reactions).balanced).toBe(true);
      // The held face is A's top: its arrows are drawn above it.
      expect(
        support.normal.map((value) => Math.round(value * 1e9) / 1e9),
      ).toEqual([0, 0, 1]);
    });

  test("gap 0.2 mm, large deformation", async () => {
    const { reactions } = await solve(0.2, { increments: 1 });
    const [support] = reactions.supports;
    expect(Math.abs(support.force[0] - LOAD) / LOAD).toBeLessThan(1e-4);
    expect(reactionBalance(reactions).balanced).toBe(true);
  });
});

test("a 50 mm gap, five times the block it is crossed by, is refused", async () => {
  await expect(solve(50)).rejects.toThrow(
    "Body 2 would have to move 50 mm to reach the contact that holds it, more than its own size (17 mm). " +
      "A small-deformation solve does not follow a move that large: close the gap in the model, or add a support.",
  );
});
