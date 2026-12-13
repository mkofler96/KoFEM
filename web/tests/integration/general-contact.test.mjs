// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contact between all bodies (KOF-502) through the app's solve path: the
// setting reaches the Rust module (crates/kofem-fem/src/general_contact.rs)
// through solveSolidInRust, as the solver worker calls it, with no contact
// picked. The C++ engine has no contact path, so the checks are against
// exact solutions and against the picked-contact solve.
//
//   - The two-bar case of contact-connections.spec.ts: 10 × 4 × 4 mm steel
//     bars 0.5 mm apart, the far end of B pushed 1 mm, carry 84 000 N at a
//     uniform 5 250 MPa — the same as with the end faces picked as a contact.
//   - A picked contact gives the same result with the setting on or off.
//   - The rigid-body pre-check leaves a body that only contact can hold to
//     the contact solve, as it does for a picked contact.
//   - The sheet-metal hook interlock of KOF-478 (GitHub #654): a U clip whose
//     two hooks pass through the slots of an L-bracket, 0.2 mm clearance all
//     round, pulled 0.4 mm. With the setting off, the hooks pass through the
//     bracket; with it on, they catch on its back with no face picked.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { solveSolidInRust } from "../../src/lib/solve/amg.ts";
import {
  modelRigidBodyInput,
  unheldBodiesMessage,
} from "../../src/lib/solve/rigidBody.ts";
import { buildVertexIndexer } from "../../src/lib/solveMeshPacking.ts";
import { boxHexMesh } from "../../../examples/validation/lib/mesh.mjs";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine, loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const GAP = 0.5;
const LENGTH = 10;
const SIDE = 4;
const YOUNG = 210000;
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

const materials = [
  { id: 1, name: "Steel", young: YOUNG, poisson: 0.3, density: 7.85e-9 },
];
const properties = [
  { id: 1, materialId: 1 },
  { id: 2, materialId: 1 },
];

// Bar A (x ∈ [0, 10], 2×2 across) and bar B (x ∈ [10.5, 20.5], 3×3 across),
// as tetrahedra.
function bars() {
  const barA = boxHexMesh(LENGTH, SIDE, SIDE, 4, 2, 2);
  const barB = boxHexMesh(LENGTH, SIDE, SIDE, 4, 3, 3);
  const nodes = [];
  barA.vertices.forEach((v, i) =>
    nodes.push({ id: i, x: v[0], y: v[1], z: v[2] }),
  );
  barB.vertices.forEach((v, i) =>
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
  barA.hexahedra.forEach((hex) => add(hex, 0, 1));
  barB.hexahedra.forEach((hex) => add(hex, ID_OFFSET, 2));
  return { nodes, elements };
}

const onPlane = (nodes, x) =>
  nodes.filter((node) => Math.abs(node.x - x) < 1e-9).map((node) => node.id);

// The bars on rollers, B's far end pushed `push` toward A.
async function solveBars({ push, contacts, generalContact }) {
  const { nodes, elements } = bars();
  const constraints = [];
  for (const node of nodes) {
    if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0 });
    if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1 });
    if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2 });
  }
  for (const nodeId of onPlane(nodes, 2 * LENGTH + GAP))
    constraints.push({ nodeId, dof: 0, prescribedValue: -push });
  const logs = [];
  const vid = buildVertexIndexer(nodes);
  const result = await solveSolidInRust(
    fem,
    {
      nodes,
      elements,
      materials,
      properties,
      constraints,
      loads: [],
      contacts,
      generalContact,
    },
    1,
    "amg",
    vid,
    vid,
    undefined,
    neverAsk,
    (line) => logs.push(line),
  );
  return { nodes, result, logs };
}

const pickedEnds = (nodes) => [
  {
    name: "Contact1",
    facesA: [{ nodeIds: onPlane(nodes, LENGTH) }],
    facesB: [{ nodeIds: onPlane(nodes, LENGTH + GAP) }],
    finiteSliding: false,
  },
];

describe("two bars across a gap, no contact picked", () => {
  test("carry 84 000 N at a uniform 5 250 MPa with contact between all bodies", async () => {
    const { result, logs } = await solveBars({
      push: 1,
      contacts: [],
      generalContact: { limit: null, finiteSliding: false },
    });
    const { contact } = result;
    expect(contact).not.toBeNull();
    expect(contact.general).not.toBeNull();
    expect(contact.general.touchingInterfaces).toBe(1);
    expect(Math.abs(contact.force - 84000) / 84000).toBeLessThan(1e-5);
    for (const [index, pressure] of contact.pressure.entries()) {
      if (contact.closed[index] === 0) continue;
      expect(Math.abs(pressure - 5250) / 5250).toBeLessThan(1e-5);
    }
    expect(contact.closed.every((closed) => closed === 1)).toBe(true);
    // 0.5 mm is wider than the default limit (1 % of the 21 mm diagonal):
    // the faces are paired after the first solve passes them through.
    expect(contact.general.rounds).toBeGreaterThanOrEqual(1);
    expect(logs.some((line) => line.includes("round 1"))).toBe(true);
  });

  // Its pairs slide as it is set (KOF-613): paired anew on the displaced
  // surfaces, the flat ends still meet as one.
  test("carry the same force with its pairs sliding finitely", async () => {
    const { result, logs } = await solveBars({
      push: 1,
      contacts: [],
      generalContact: { limit: null, finiteSliding: true },
    });
    const { contact } = result;
    expect(contact.closed.every((closed) => closed === 1)).toBe(true);
    expect(Math.abs(contact.force - 84000) / 84000).toBeLessThan(1e-5);
    expect(
      logs.some((line) =>
        line.includes(
          "the pairs found paired anew on the displaced surfaces (finite sliding)",
        ),
      ),
    ).toBe(true);
  });

  test("pass through each other with it off", async () => {
    const { result } = await solveBars({
      push: 1,
      contacts: [],
      generalContact: null,
    });
    expect(result.contact).toBeNull();
  });
});

test("a picked contact gives the same result with the setting on or off", async () => {
  const { nodes } = await solveBars({
    push: 1,
    contacts: [],
    generalContact: null,
  });
  const off = await solveBars({
    push: 1,
    contacts: pickedEnds(nodes),
    generalContact: null,
  });
  const on = await solveBars({
    push: 1,
    contacts: pickedEnds(nodes),
    generalContact: { limit: null, finiteSliding: false },
  });
  expect(on.result.contact.nodeIds).toEqual(off.result.contact.nodeIds);
  expect(on.result.contact.force).toBeCloseTo(off.result.contact.force, 6);
  const worst = on.result.displacements.reduce(
    (max, value, index) =>
      Math.max(max, Math.abs(value - off.result.displacements[index])),
    0,
  );
  expect(worst).toBeLessThan(1e-12);
});

test("the rigid-body pre-check leaves a body only contact holds to the contact solve", () => {
  const { nodes, elements } = bars();
  // Bar A on its rollers, bar B on nothing.
  const constraints = [];
  for (const node of nodes) {
    if (node.id >= ID_OFFSET) continue;
    if (node.x === 0) constraints.push({ nodeId: node.id, dof: 0 });
    if (node.y === 0) constraints.push({ nodeId: node.id, dof: 1 });
    if (node.z === 0) constraints.push({ nodeId: node.id, dof: 2 });
  }
  const model = { nodes, elements, constraints, properties };
  expect(
    unheldBodiesMessage(fem, modelRigidBodyInput(model), properties),
  ).not.toBeNull();
  expect(
    unheldBodiesMessage(
      fem,
      modelRigidBodyInput({
        ...model,
        generalContact: { limit: null, finiteSliding: false },
      }),
      properties,
    ),
  ).toBeNull();
});

// The hook interlock of KOF-478: P1 (body 2) a 16 × 20 × 1 mm L-bracket, its
// upright at x ∈ [0, 1] with two 2.4 mm slots; P2 (body 1) a U clip whose two
// hooks pass through the slots, their tips behind the upright at x = −1.2 to
// −0.2. The bracket's base is fixed; the clip's far face (x = 11.2) is pulled
// 0.4 mm away from the upright, which closes the 0.2 mm behind the hooks.
describe("the KOF-478 hook interlock", () => {
  const STEP = new URL("../fixtures/hook-interlock.step", import.meta.url);
  const PULL = 0.4;
  let model = null;

  beforeAll(async () => {
    const engine = await loadEngine();
    engine.tessellate_step(
      new Uint8Array(readFileSync(STEP)),
      TESSELLATION_OPTIONS,
    );
    const mesh = engine.generate_fem_mesh(
      JSON.stringify({
        max_element_size: 0.5,
        min_element_size: 0.05,
        grading: 0.3,
        second_order: false,
      }),
    );
    const vertices = mesh.vertices;
    const nodes = [];
    for (let vertex = 0; vertex < vertices.length / 3; vertex++)
      nodes.push({
        id: vertex + 1,
        x: vertices[3 * vertex],
        y: vertices[3 * vertex + 1],
        z: vertices[3 * vertex + 2],
      });
    const elements = [];
    const bodyOf = new Map();
    for (let tet = 0; tet < mesh.tetrahedra.length / 4; tet++) {
      const nodeIds = Array.from(
        mesh.tetrahedra.subarray(4 * tet, 4 * tet + 4),
        (vertex) => vertex + 1,
      );
      const body = mesh.bodyIds[tet];
      for (const id of nodeIds) bodyOf.set(id, body);
      elements.push({
        id: tet + 1,
        type: "CTETRA",
        nodeIds,
        propertyId: body,
      });
    }
    const constraints = [];
    for (const node of nodes) {
      const body = bodyOf.get(node.id);
      if (body === 2 && Math.abs(node.z) < 1e-9)
        for (const dof of [0, 1, 2]) constraints.push({ nodeId: node.id, dof });
      if (body === 1 && Math.abs(node.x - 11.2) < 1e-9)
        for (const [dof, value] of [
          [0, PULL],
          [1, 0],
          [2, 0],
        ])
          constraints.push({ nodeId: node.id, dof, prescribedValue: value });
    }
    model = { nodes, elements, constraints, bodyOf };
  });

  // How far the hooks' tips end up past the upright's back (x = 0): each
  // node of the tips' inner faces (x = −0.2 at the start) against the node
  // of the upright's back face nearest to it across, both deformed.
  function crossing(displacements) {
    const { nodes, bodyOf } = model;
    const at = (index) => nodes[index].x + displacements[3 * index];
    const back = [];
    const tips = [];
    nodes.forEach((node, index) => {
      const body = bodyOf.get(node.id);
      if (body === 2 && Math.abs(node.x) < 1e-9) back.push(index);
      if (body === 1 && Math.abs(node.x + 0.2) < 1e-9) tips.push(index);
    });
    let deepest = Number.NEGATIVE_INFINITY;
    for (const tip of tips) {
      let nearest = back[0];
      let best = Number.POSITIVE_INFINITY;
      for (const face of back) {
        const across =
          (nodes[face].y - nodes[tip].y) ** 2 +
          (nodes[face].z - nodes[tip].z) ** 2;
        if (across < best) {
          best = across;
          nearest = face;
        }
      }
      deepest = Math.max(deepest, at(tip) - at(nearest));
    }
    return deepest;
  }

  async function solveHook(generalContact) {
    const logs = [];
    const vid = buildVertexIndexer(model.nodes);
    const result = await solveSolidInRust(
      fem,
      {
        nodes: model.nodes,
        elements: model.elements,
        materials,
        properties,
        constraints: model.constraints,
        loads: [],
        contacts: [],
        generalContact,
      },
      1,
      "amg",
      vid,
      vid,
      undefined,
      neverAsk,
      (line) => logs.push(line),
    );
    return { result, logs };
  }

  test("the hooks pass through the bracket with general contact off", async () => {
    const { result } = await solveHook(null);
    expect(result.contact).toBeNull();
    // The clip moves 0.4 mm rigidly: 0.2 mm through the bracket.
    expect(crossing(result.displacements)).toBeGreaterThan(0.19);
  });

  test("solves with contact between all bodies and no picked contact faces", async () => {
    const { result, logs } = await solveHook({
      limit: null,
      finiteSliding: false,
    });
    const { contact } = result;
    expect(contact).not.toBeNull();
    const general = contact.general;
    expect(general).not.toBeNull();
    // The default limit (1 % of the ~31 mm diagonal) catches the 0.2 mm
    // clearances before the solve.
    expect(general.limit).toBeGreaterThan(0.2);
    expect(general.touchingInterfaces).toBeGreaterThanOrEqual(1);
    expect(contact.force).toBeGreaterThan(0);
    expect(contact.closed.some((closed) => closed === 1)).toBe(true);
    // The hooks catch on the bracket's back instead of passing through it.
    expect(crossing(result.displacements)).toBeLessThan(0.01 * PULL);
    // The clearances are narrower than the elements: reported, solved.
    expect(general.narrowGaps.length).toBeGreaterThan(0);
    expect(logs.some((line) => line.startsWith("Contact converged"))).toBe(
      true,
    );
    console.log(
      `hook interlock: ${model.elements.length} tets, contact force ${contact.force.toFixed(1)} N, ` +
        `${contact.closed.filter((closed) => closed === 1).length} of ${contact.nodeIds.length} slave nodes touching, ` +
        `${general.touchingInterfaces} of ${general.interfaces} interfaces touching, ${general.candidatePairs} candidate pairs, ` +
        `${general.rounds} round(s), crossing ${crossing(result.displacements).toExponential(2)} mm`,
    );
  });
});
