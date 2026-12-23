// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contact under large deformation through the app's solve path (KOF-487):
// solveSolidInRust with `largeDeformation` and contacts, as the solver
// worker calls it, into the Rust module's finite-deformation contact
// (crates/kofem-fem/src/finite_contact.rs). Neither the C++ engine nor the
// small-sliding contact had this path, so the check is against the exact
// answer:
//
// Two Neo-Hookean boxes along x, 0.5 apart, meshed independently with
// different divisions, on rollers, box B's far end pushed towards box A until
// both are compressed by a fifth of their length. The bars are in series and
// free to spread, so each is in uniaxial stress at the same stretch: the
// contact carries the closed-form uniaxial force, as a uniform Cauchy
// pressure over the spread interface; both preconditioners.

import { beforeAll, expect, test } from "bun:test";
import { solveSolidInRust } from "../../src/lib/solve/amg.ts";
import { buildVertexIndexer } from "../../src/lib/solveMeshPacking.ts";
import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const GAP = 0.5;
const LENGTH = 10;
const SIDE = 4;
const YOUNG = 100;
const POISSON = 0.3;
const STRETCH = 0.8;
const ID_OFFSET = 1000;

const neverAsk = () => {
  throw new Error("the continuation prompt must not appear");
};

// A hexahedron as six tetrahedra around its 0–6 diagonal.
const KUHN = [
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
  [0, 5, 1, 6],
];

// Box A (x ∈ [0, 10], 2×2 across) and box B (x ∈ [10.5, 20.5], 3×3
// across), of tetrahedra.
function gappedBoxes() {
  const boxA = boxHexMesh(LENGTH, SIDE, SIDE, 4, 2, 2);
  const boxB = boxHexMesh(LENGTH, SIDE, SIDE, 4, 3, 3);
  const nodes = [];
  boxA.vertices.forEach((v, i) =>
    nodes.push({ id: i, x: v[0], y: v[1], z: v[2] }),
  );
  boxB.vertices.forEach((v, i) =>
    nodes.push({ id: ID_OFFSET + i, x: v[0] + LENGTH + GAP, y: v[1], z: v[2] }),
  );
  const elements = [];
  const add = (hex, offset, propertyId) => {
    const ids = hex.map((n) => offset + n);
    for (const tet of KUHN)
      elements.push({
        id: elements.length + 1,
        type: "CTETRA",
        nodeIds: tet.map((k) => ids[k]),
        propertyId,
      });
  };
  boxA.hexahedra.forEach((hex) => add(hex, 0, 1));
  boxB.hexahedra.forEach((hex) => add(hex, ID_OFFSET, 2));
  return { nodes, elements };
}

const onPlane = (nodes, x) =>
  nodes.filter((node) => Math.abs(node.x - x) < 1e-9).map((node) => node.id);

// The lateral stretch where σyy = μ·(λ₂² − 1) + λ·ln(STRETCH·λ₂²) vanishes,
// and σxx there: compressible Neo-Hookean in uniaxial stress.
function uniaxial() {
  const lambda = (YOUNG * POISSON) / ((1 + POISSON) * (1 - 2 * POISSON));
  const mu = YOUNG / (2 * (1 + POISSON));
  const condition = (lateral) =>
    mu * (lateral * lateral - 1) +
    lambda * Math.log(STRETCH * lateral * lateral);
  let [low, high] = [0.1, 3];
  for (let i = 0; i < 200; i++) {
    const middle = (low + high) / 2;
    if (condition(middle) > 0) high = middle;
    else low = middle;
  }
  const lateral = (low + high) / 2;
  const jacobian = STRETCH * lateral * lateral;
  const sigmaXX =
    (mu * (STRETCH * STRETCH - 1) + lambda * Math.log(jacobian)) / jacobian;
  return { lateral, sigmaXX };
}

// Push box B a fifth of the bars' length past the gap with `method` and
// check the force, the pressures and the spread against the closed form.
async function pressedBoxes(method) {
  const { nodes, elements } = gappedBoxes();
  const push = GAP + 2 * LENGTH * (1 - STRETCH);
  const constraints = [];
  for (const node of nodes) {
    if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0, group: 0 });
    if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1, group: 0 });
    if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2, group: 0 });
    if (Math.abs(node.x - (2 * LENGTH + GAP)) < 1e-9)
      constraints.push({
        nodeId: node.id,
        dof: 0,
        group: 1,
        prescribedValue: -push,
      });
  }
  const logs = [];
  const vid = buildVertexIndexer(nodes);
  const result = await solveSolidInRust(
    fem,
    {
      nodes,
      elements,
      loads: [],
      materials: [
        {
          id: 1,
          name: "Rubber",
          young: YOUNG,
          poisson: POISSON,
          density: 1e-9,
          law: "neoHookean",
        },
      ],
      properties: [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1 },
      ],
      constraints,
      contacts: [
        {
          name: "Contact1",
          facesA: [{ nodeIds: onPlane(nodes, LENGTH) }],
          facesB: [{ nodeIds: onPlane(nodes, LENGTH + GAP) }],
        },
      ],
      largeDeformation: { increments: 10 },
    },
    1,
    method,
    vid,
    vid,
    undefined,
    neverAsk,
    (line) => logs.push(line),
  );
  const { lateral, sigmaXX } = uniaxial();
  const force = -sigmaXX * lateral * lateral * SIDE * SIDE;
  const contact = result.contact;
  expect(contact).not.toBeNull();
  expect(contact.closed.every((closed) => closed === 1)).toBe(true);
  // The contact passes on the pushed end's reaction, the closed-form force.
  expect(Math.abs(contact.force - force) / force).toBeLessThan(1e-6);
  expect(
    Math.abs(result.reactions.supports[1].force[0] + force) / force,
  ).toBeLessThan(1e-6);
  // A uniform Cauchy pressure on the spread interface.
  for (const pressure of contact.pressure)
    expect(Math.abs(pressure + sigmaXX) / -sigmaXX).toBeLessThan(1e-6);
  // Both boxes spread by the uniaxial lateral stretch.
  nodes.forEach((node, index) => {
    expect(
      Math.abs(result.displacements[3 * index + 1] - (lateral - 1) * node.y),
    ).toBeLessThan(1e-6 * SIDE);
  });
  expect(
    logs.some((line) => line.startsWith("Large deformation converged")),
  ).toBe(true);
  expect(logs.some((line) => /slave nodes touching/.test(line))).toBe(true);
}

for (const method of ["amg", "gauss-seidel"])
  test(`two boxes pressed a fifth of their length carry the uniaxial force, ${method}`, () =>
    pressedBoxes(method));
