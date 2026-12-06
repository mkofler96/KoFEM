// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Removing a bonded interface (KOF-541) on the real pipeline: test_files/
// two_boxes.stp (two 20×10×10 boxes touching on the 10×10 face at x = 20) is
// imported and meshed by the engine, stored as the app stores it, and the
// removed interface is opened by the Rust split (lib/interfaceSplit). Checks:
//   - a bonded interface leaves the mesh exactly as the engine made it;
//   - a removed one gives each body its own nodes on the face, at the same
//     positions, and lists the face's surface triangles once per side;
//   - a tie picked on the two sides of the removed face (BcFaceEntry.solidId)
//     re-resolves on the mesh to each body's own nodes of the face;
//   - with the interface removed and a constraint tie across the face, the
//     cantilever solves to the bonded result within solver precision: the tie
//     restores what the removal took away, and nothing else changed.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, test } from "bun:test";
import { detectInterfaces } from "../../src/lib/interfaces.ts";
import { splitRemovedInterfaces } from "../../src/lib/interfaceSplit.ts";
import { storedMesh } from "../../src/lib/storedMesh.ts";
import { carryGroupsToMesh } from "../../src/lib/remeshGroups.ts";
import { solveSolidInRust } from "../../src/lib/solve/amg.ts";
import { tieWeighting } from "../../src/lib/solve/tieMortar.ts";
import {
  expandTiedDisplacements,
  weldTies,
} from "../../src/lib/solve/solid.ts";
import { loadEngine, loadFem } from "../support/wasm.mjs";

const INTERFACE_X = 20;
const TIP_X = 40;
const properties = [
  { id: 1, materialId: 1 },
  { id: 2, materialId: 1 },
];
const materials = [
  { id: 1, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
];

let fem = null;
let interfaces = null;
let bonded = null;
let removed = null;

// Node ids each body's tetrahedra use.
function bodyNodes(mesh, body) {
  return new Set(
    mesh.elements
      .filter((element) => element.propertyId === body)
      .flatMap((element) => element.nodeIds),
  );
}

function sharedNodes(mesh) {
  const first = bodyNodes(mesh, 1);
  return [...bodyNodes(mesh, 2)].filter((id) => first.has(id));
}

beforeAll(async () => {
  fem = await loadFem();
  const engine = await loadEngine();
  const bytes = new Uint8Array(
    readFileSync(new URL("../../../test_files/two_boxes.stp", import.meta.url)),
  );
  const tess = engine.tessellate_step(
    bytes,
    JSON.stringify({ deflection_relative: 0.001, angular_deflection: 0.5 }),
  );
  const triangles = [];
  for (let at = 0; at < tess.triangles.length / 3; at++)
    triangles.push([
      tess.triangles[3 * at],
      tess.triangles[3 * at + 1],
      tess.triangles[3 * at + 2],
    ]);
  interfaces = detectInterfaces({
    points: [],
    triangles,
    bodyIds: Array.from(tess.triangleBodyIds),
    faceIds: Array.from(tess.triangleFaceIds),
  });
  const dto = engine.generate_fem_mesh(
    JSON.stringify({
      max_element_size: 5.0,
      min_element_size: 0.5,
      grading: 0.3,
      second_order: false,
      elementsperedge: 2.0,
      elementspercurve: 2.0,
      optsteps_2d: 3,
      optsteps_3d: 3,
    }),
  );
  engine.free_geometry_cache();
  bonded = storedMesh(
    dto,
    { properties, suppressedBodyIds: [], shellBodyIds: new Set() },
    () => undefined,
  );
  removed = splitRemovedInterfaces(
    bonded,
    interfaces.map((i) => ({ ...i, removed: true })),
    properties,
  );
});

describe("the mesh", () => {
  test("a bonded interface leaves the mesh as the engine made it", () => {
    expect(splitRemovedInterfaces(bonded, interfaces, properties)).toBe(bonded);
    expect(sharedNodes(bonded).length).toBeGreaterThan(0);
  });

  test("a removed interface duplicates its nodes, one set per body", () => {
    const shared = sharedNodes(bonded);
    expect(sharedNodes(removed)).toEqual([]);
    expect(removed.nodes.length).toBe(bonded.nodes.length + shared.length);
    expect(removed.elements.length).toBe(bonded.elements.length);
    // Body 1 keeps the engine's nodes; body 2 moved onto copies at the same
    // places, all on the interface plane.
    const byId = new Map(removed.nodes.map((node) => [node.id, node]));
    const copies = removed.nodes.slice(bonded.nodes.length);
    for (const copy of copies)
      expect(Math.abs(copy.x - INTERFACE_X)).toBeLessThan(1e-9);
    const atPlane = (body) =>
      [...bodyNodes(removed, body)]
        .map((id) => byId.get(id))
        .filter((node) => Math.abs(node.x - INTERFACE_X) < 1e-9)
        .map((node) => `${node.x},${node.y},${node.z}`)
        .sort();
    expect(atPlane(1)).toHaveLength(shared.length);
    expect(atPlane(2)).toEqual(atPlane(1));
  });

  test("the face's surface triangles come back once per side, on the same CAD face", () => {
    const face = interfaces[0].faceIds[0];
    const count = (mesh) =>
      mesh.surfaceFaceIds.filter((id) => id === face).length;
    expect(count(bonded)).toBeGreaterThan(0);
    expect(count(removed)).toBe(2 * count(bonded));
    expect(removed.surfaceTriangles.length).toBe(
      bonded.surfaceTriangles.length + count(bonded),
    );
  });
});

describe("a tie picked on the two sides of the removed face", () => {
  test("keeps each side to its own body's nodes on the new mesh", () => {
    const face = interfaces[0].faceIds[0];
    const side = (solidId) => ({
      id: solidId,
      label: `Face ${solidId}`,
      nodeIds: [],
      geometry: "face",
      cadFaceId: face,
      solidId,
    });
    const carried = carryGroupsToMesh(
      {
        bcGroups: [],
        loadGroups: [],
        couplingGroups: [],
        contactGroups: [],
        tieGroups: [
          {
            id: 1,
            name: "Tie 1",
            facesA: [side(1)],
            facesB: [side(2)],
            extent: "full",
            searchDistance: 0,
            method: "mpc",
          },
        ],
      },
      removed.surfaceTriangles,
      removed.surfaceFaceIds,
      new Set(removed.nodes.map((node) => node.id)),
      new Map(),
      new Map(),
      removed.elements,
    );
    expect(carried.dropped).toEqual([]);
    const [tie] = carried.tieGroups;
    const onPlane = (body) =>
      [...bodyNodes(removed, body)]
        .filter(
          (id) =>
            Math.abs(
              removed.nodes.find((node) => node.id === id).x - INTERFACE_X,
            ) < 1e-9,
        )
        .sort((p, q) => p - q);
    expect(tie.facesA[0].nodeIds).toEqual(onPlane(1));
    expect(tie.facesB[0].nodeIds).toEqual(onPlane(2));
    expect(tie.facesA[0].nodeIds.some((id) => onPlane(2).includes(id))).toBe(
      false,
    );
  });
});

// The cantilever: x = 0 clamped, the tip face at x = 40 pulled down.
async function solveCantilever(mesh, tieGroups) {
  const constraints = [];
  const tip = [];
  for (const node of mesh.nodes) {
    if (Math.abs(node.x) < 1e-9)
      for (let dof = 0; dof < 3; dof++)
        constraints.push({ nodeId: node.id, dof });
    if (Math.abs(node.x - TIP_X) < 1e-9) tip.push(node.id);
  }
  const loads = tip.map((nodeId) => ({
    nodeId,
    dof: 1,
    value: -1000 / tip.length,
  }));
  const model = weldTies(
    mesh.nodes,
    mesh.elements,
    tieGroups,
    () => undefined,
    tieGroups.length > 0 ? tieWeighting(1, fem) : null,
  );
  const result = await solveSolidInRust(
    fem,
    {
      nodes: model.solveNodes,
      elements: model.tiedElements,
      materials,
      properties,
      constraints,
      loads,
      constraintTies: model.constraints,
      constraintMasterFaces: model.constraintMasterFaces,
    },
    1,
    "amg",
    model.vid,
    model.vidTied,
    undefined,
    () => {
      throw new Error("the continuation prompt must not appear");
    },
    () => undefined,
  );
  const disp = expandTiedDisplacements(mesh.nodes, model, result.displacements);
  const indexOf = new Map(mesh.nodes.map((node, at) => [node.id, at]));
  return { disp, indexOf, tip };
}

describe("a tie across the removed interface", () => {
  test("solves to the bonded result within solver precision", async () => {
    const reference = await solveCantilever(bonded, []);
    const plane = (body) =>
      [...bodyNodes(removed, body)].filter(
        (id) =>
          Math.abs(
            removed.nodes.find((node) => node.id === id).x - INTERFACE_X,
          ) < 1e-9,
      );
    const tied = await solveCantilever(removed, [
      {
        name: "Tie 1",
        facesA: [{ nodeIds: plane(1) }],
        facesB: [{ nodeIds: plane(2) }],
        extent: "full",
        searchDistance: 0,
        method: "mpc",
      },
    ]);
    // Every node of the bonded mesh keeps its id in the split one (body 1's
    // side), so the two fields compare node by node.
    let worst = 0;
    let largest = 0;
    for (const node of bonded.nodes)
      for (let dof = 0; dof < 3; dof++) {
        const want = reference.disp[3 * reference.indexOf.get(node.id) + dof];
        const got = tied.disp[3 * tied.indexOf.get(node.id) + dof];
        worst = Math.max(worst, Math.abs(got - want));
        largest = Math.max(largest, Math.abs(want));
      }
    const tipDeflection = (run) =>
      run.tip.reduce(
        (sum, id) => sum + run.disp[3 * run.indexOf.get(id) + 1],
        0,
      ) / run.tip.length;
    console.log(
      `[interface-split] tip uy bonded ${tipDeflection(reference).toExponential(6)} mm, ` +
        `removed + tie ${tipDeflection(tied).toExponential(6)} mm, ` +
        `max |Δu| ${worst.toExponential(3)} of max |u| ${largest.toExponential(3)}`,
    );
    expect(largest).toBeGreaterThan(0);
    expect(worst / largest).toBeLessThan(1e-6);
  });
});
