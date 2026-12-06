// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The crane hook screwed to its holder: shell walls, beam screws joined to
// their holes by RBE3, and the hook, plate and pin as solid tetrahedra. The
// models, options and results are in README.md, "Screwed hook".
//
//   cd web && bun ../examples/unvalidated/crane-hook/screwed-crane.mjs \
//     [--order 1|2] [--model screwed|rigid|bonded|solid] [--engagement <mm>] [--pin-arc <deg>] <h mm> [<h mm> …]
//
// Not run by CI: the hook is not validated (README.md).

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { rustFem } from "../../validation/lib/solver.mjs";
import { renderPng } from "../../validation/lib/render.mjs";
import { loadEngine, meshStep } from "../../shell-coupling/lib.mjs";
import {
  buildCoupledModel,
  dropCouplingsOnFixedNodes,
  extractThinWallShells,
  shellWallTets,
} from "../../../web/src/lib/shellize.ts";

const here = dirname(fileURLToPath(import.meta.url));
const STEP = join(here, "../../../test_files/full-crane-hook.step");
const STEEL = { young: 210000, poisson: 0.3 };
const ALUMINIUM = { young: 70000, poisson: 0.33 };
const HOLDER = 1;
const HOOK = 2;
const PIN = 3;
// Body → 0-based material: holder and pin steel, hook aluminium.
const MATERIALS = [STEEL, ALUMINIUM];
const MATERIAL_OF_BODY = { 1: 0, 2: 1, 3: 0 };
const CLAMP_FACE = 7;
const LOAD_FACES = [66, 67];
const TOTAL_LOAD = [0, -2000, 0];
// The hook's eye and the pin's cylinder.
const EYE_FACE = 24;
const PIN_FACE = 65;
const PIN_AXIS = { y: -277.5, z: 0, radius: 12.5 };
// The hook's top face, on the holder's bottom plate.
const SEAT_FACE = 4;
const MAX_WALL = 2;
const NO_SHELLS = {
  walls: [],
  shellBody: -1,
  shellVerts: [],
  shellTris: [],
  shellThk: [],
  shellSrc: [],
  shellTriSrc: [],
};
// Each screw: its hole in the plate, then its hole in the hook.
const SCREWS = [
  { name: "screw z = +20", plateHole: 20, hookHole: 44 },
  { name: "screw z = −20", plateHole: 21, hookHole: 43 },
];
const SCREW_ELEMENTS = 3;
// A round section filling the Ø12 mm hole: A = πd²/4, I = πd⁴/64 and
// J = πd⁴/32 (Saint-Venant), and the shear area κ·A with Cowper's
// κ = 6(1 + ν)/(7 + 6ν) for a solid circle (G. R. Cowper, "The Shear
// Coefficient in Timoshenko's Beam Theory", J. Appl. Mech. 33, 1966; the
// formula is quoted openly in
// https://en.wikipedia.org/wiki/Timoshenko%E2%80%93Ehrenfest_beam_theory).
// The screws are short and far stiffer than the 0.5 mm walls, so the answer
// hardly depends on the section.
const SCREW_DIAMETER = 12;
const SCREW_MATERIAL = STEEL;
const DISTRIBUTING = 0;
const KINEMATIC = 2;
const DISTRIBUTING_SURFACE = 4;
const TOLERANCE = 1e-10;

const args = process.argv.slice(2);
const option = (name, values) => {
  const at = args.indexOf(name);
  if (at < 0) return values[0];
  const value = args[at + 1];
  if (!values.includes(value))
    throw new Error(`${name} takes ${values.join(" or ")}, got ${value}`);
  args.splice(at, 2);
  return value;
};
const order = Number(option("--order", ["2", "1"]));
const kind = option("--model", ["screwed", "rigid", "bonded", "solid"]);
// Screwed and rigid, the seat is opened and the screws alone hold the hook.
const opened = kind === "screwed" || kind === "rigid";
const measure = (name, unit, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(args[at + 1]);
  if (!(value > 0)) throw new Error(`${name} takes ${unit}, got ${args[at + 1]}`);
  args.splice(at, 2);
  return value;
};
// How deep into the hook's hole, from its mouth at the seat, a screw's
// coupling reaches: the engaged thread. Without it, the whole hole wall.
const engagement = measure("--engagement", "a depth in mm", null);
// The pin bears on the bottom of the hook's eye: the tie keeps the eye's
// wall and the pin's surface within this angle of straight down.
const pinArc = measure("--pin-arc", "a half-angle in degrees", 45);
if (pinArc > 180) throw new Error(`--pin-arc takes at most 180 degrees, got ${pinArc}`);
const sizes = args.map(Number);
if (sizes.length === 0 || !sizes.every((h) => h > 0))
  throw new Error(
    "usage: screwed-crane.mjs [--order 1|2] [--model screwed|rigid|bonded|solid] [--engagement <mm>] [--pin-arc <deg>] <h mm> [<h mm> …]",
  );

const engine = await loadEngine();
const fem = await rustFem();
for (const h of sizes) console.log(JSON.stringify(solve(h)));

function solve(h) {
  const label = `${kind}, order ${order}, ${h} mm`;
  const meshed = meshStep(engine, STEP, { maxElementSize: h });
  const mesh = opened ? openSeat(meshed) : meshed;
  // The holder's walls are 0.5 mm; its 5 mm base plate stays solid as in the
  // bonded model (README, Bodies). Opened from the hook, the plate is a free
  // 5 mm wall the default 15 mm limit would shell, screw holes and all.
  // All-solid keeps every holder tetrahedron: the reference for the shells.
  const shells = kind === "solid" ? NO_SHELLS : extractThinWallShells(mesh, { maxWall: MAX_WALL });
  if (kind !== "solid" && shells.shellBody !== HOLDER)
    throw new Error(`${label}: the shelled body is ${shells.shellBody}, not the holder`);
  // Opened, the hook's seat nodes copy the holder's, and only declaring the
  // hook separate keeps the walls from joining it.
  const model = buildCoupledModel(mesh, shells, shellWallTets(mesh, shells), {
    ties: [{ name: "Pin", ...tieSides(mesh), maxSeparation: Infinity }],
    separateBodies: opened ? [HOOK] : [],
  });
  const tetBodyOfPool = poolBodies(model);
  // Opened, the shells join the holder's plate, never the hook: the screws
  // are the hook's only connection to the holder. Bonded, the walls' feet are
  // meshed onto the hook too, and their seam rightly reaches it.
  model.coupling.ref.forEach((ref, k) => {
    if (!opened) return;
    if (model.coupling.mpc[k] !== 1 && model.coupling.mpc[k] !== 3) return;
    for (let i = model.coupling.offsets[k]; i < model.coupling.offsets[k + 1]; i++)
      if (tetBodyOfPool.get(model.coupling.solid[i])?.has(HOOK))
        throw new Error(`${label}: a shell seam coupling reaches the hook`);
  });

  const pool = [...model.pool];
  const point = (pi) => [pool[3 * pi], pool[3 * pi + 1], pool[3 * pi + 2]];
  const facets = (face) => {
    const list = [];
    for (let t = 0; t < mesh.surfFace.length; t++) {
      if (mesh.surfFace[t] !== face) continue;
      const facet = [0, 1, 2].map((k) => model.solidPool.get(mesh.surfTri[3 * t + k]));
      if (facet.some((pi) => pi === undefined))
        throw new Error(`${label}: CAD face ${face} has a vertex outside the solid`);
      list.push(facet);
    }
    if (list.length === 0) throw new Error(`${label}: CAD face ${face} has no facets`);
    return list;
  };

  // The screws: beam nodes appended to the pool, from the centroid of the
  // plate hole to the centroid of the hook hole.
  const couplingNodes = [];
  const screws = [];
  const beamElements = [];
  if (kind === "screwed")
    for (const screw of SCREWS) {
      const plate = facets(screw.plateHole);
      const top = areaCentroid(plate, point);
      const hook = hookGrip(facets(screw.hookHole), top, pool, point);
      const bottom = hook.centroid;
      const nodes = [];
      for (let e = 0; e <= SCREW_ELEMENTS; e++) {
        const along = e / SCREW_ELEMENTS;
        nodes.push(pool.length / 3);
        pool.push(...[0, 1, 2].map((c) => top[c] + (bottom[c] - top[c]) * along));
      }
      for (let e = 0; e < SCREW_ELEMENTS; e++) beamElements.push(nodes[e], nodes[e + 1]);
      couplingNodes.push(
        { ref: nodes[0], nodes: [...new Set(plate.flat())], kind: DISTRIBUTING_SURFACE, weights: null },
        { ref: nodes.at(-1), ...hook },
      );
      screws.push({ ...screw, nodes, length: Math.hypot(...bottom.map((v, c) => v - top[c])) });
    }
  // Rigid, each screw is one RBE2: a reference node on the screw's axis that
  // both holes' nodes follow rigidly, as a bolt that does not deform.
  if (kind === "rigid")
    for (const screw of SCREWS) {
      const plate = facets(screw.plateHole);
      const top = areaCentroid(plate, point);
      const hook = hookGrip(facets(screw.hookHole), top, pool, point);
      const bottom = hook.centroid;
      const ref = pool.length / 3;
      pool.push(...[0, 1, 2].map((c) => (top[c] + bottom[c]) / 2));
      const hookNodes = new Set(hook.nodes);
      const plateNodes = [...new Set(plate.flat())];
      if (plateNodes.some((node) => hookNodes.has(node)))
        throw new Error(`${label}: ${screw.name}'s holes share a node: the seat was not opened`);
      couplingNodes.push({ ref, nodes: [...plateNodes, ...hook.nodes], kind: KINEMATIC, weights: null });
      screws.push({ ...screw, hookNodes: hook.nodes, axis: unit(top.map((v, c) => v - bottom[c])) });
    }

  // The clamp: every DOF of the shell nodes of face-7 facets, and the
  // translations of solid nodes on face 7 (compare-all-solid.mjs).
  const fixed = [];
  const clampedShell = new Set();
  for (let t = 0; t < shells.shellTris.length / 3; t++)
    if (shells.shellTriSrc[t] === CLAMP_FACE)
      for (let k = 0; k < 3; k++) clampedShell.add(model.shellPool[shells.shellTris[3 * t + k]]);
  for (const pi of clampedShell) for (let c = 0; c < 6; c++) fixed.push(6 * pi + c);
  for (let t = 0; t < mesh.surfFace.length; t++) {
    if (mesh.surfFace[t] !== CLAMP_FACE) continue;
    const facet = [0, 1, 2].map((k) => model.solidPool.get(mesh.surfTri[3 * t + k]));
    if (facet.every((pi) => pi !== undefined))
      for (const pi of facet) for (let c = 0; c < 3; c++) fixed.push(6 * pi + c);
  }
  const fixedDofs = [...new Set(fixed)];

  const coupling = dropCouplingsOnFixedNodes(model.coupling, fixedDofs);
  const refs = [...coupling.ref, ...couplingNodes.map((c) => c.ref)];
  const offsets = [...coupling.offsets];
  const coupled = [...coupling.solid];
  const weights = [...coupling.weights];
  for (const c of couplingNodes) {
    coupled.push(...c.nodes);
    // A surface coupling's weights are the nodes' shares of the face's area,
    // which the solve derives; these placeholders keep one per node.
    weights.push(...(c.weights ?? c.nodes.map(() => 1)));
    offsets.push(coupled.length);
  }
  const kinds = [...coupling.mpc, ...couplingNodes.map((c) => c.kind)];
  // A solid node has no rotations, so an RBE2 ties the translations only.
  const masks = [...coupling.dofMask, ...couplingNodes.map((c) => (c.kind === KINEMATIC ? 0b000111 : 0b111111))];

  const tetCount = model.tets.length / 4;
  const facetCount = model.triangles.length / 3;
  const mixed = new fem.MixedModel(
    Float64Array.from(pool),
    Uint32Array.from(model.tets),
    Uint32Array.from(model.tetBody, (body) => MATERIAL_OF_BODY[body]),
    Float64Array.from(MATERIALS.flatMap((m) => [m.young, m.poisson])),
    Uint32Array.from(model.triangles),
    Float64Array.from(model.thicknesses),
    new Uint32Array(facetCount),
    Float64Array.from([STEEL.young, STEEL.poisson]),
    order,
  );
  const couplings = new fem.Couplings(
    Uint32Array.from(refs),
    Uint32Array.from(offsets),
    Uint32Array.from(coupled),
    Int32Array.from(kinds),
    Uint32Array.from(masks),
    Float64Array.from(weights),
    1.0,
  );
  const section = roundSection(SCREW_DIAMETER, SCREW_MATERIAL.poisson);
  try {
    const nodeCount = mixed.nodeCount;
    const nodes = mixed.nodeCoordinates();
    if (beamElements.length > 0) {
      const count = beamElements.length / 2;
      mixed.addBeams(
        Uint32Array.from(beamElements),
        // The section's y axis: any direction across the screw, here +x.
        Float64Array.from(Array.from({ length: count }, () => [1, 0, 0]).flat()),
        Float64Array.from([
          section.area,
          section.inertia,
          section.inertia,
          0,
          section.torsion,
          section.shearArea,
          section.shearArea,
        ]),
        new Uint32Array(count),
        new Uint32Array(count),
        Float64Array.from([SCREW_MATERIAL.young, SCREW_MATERIAL.poisson]),
      );
    }
    mixed.assemble();

    // The load: one uniform traction over both end faces, shared as a
    // uniform traction is on the faces' nodes — A/3 to each corner of a
    // linear triangle, A/3 to each edge node of a quadratic one.
    const forces = new Float64Array(6 * nodeCount);
    const loaded = LOAD_FACES.flatMap(facets);
    const area = loaded.reduce((sum, f) => sum + triangleArea(f.map(point)), 0);
    const ends = mixed.edgeEnds();
    const edgeNode = order === 2 ? edgeLookup(ends, pool.length / 3) : null;
    for (const facet of loaded) {
      const share = triangleArea(facet.map(point)) / area / 3;
      const carriers =
        edgeNode === null
          ? facet
          : [0, 1, 2].map((k) => edgeNode(facet[k], facet[(k + 1) % 3]));
      for (const node of carriers)
        for (let c = 0; c < 3; c++) forces[6 * node + c] += share * TOTAL_LOAD[c];
    }

    const run = mixed.startSolve(
      couplings,
      Uint32Array.from(fixedDofs),
      new Float64Array(fixedDofs.length),
      forces,
      TOLERANCE,
      "amg",
    );
    while (!run.advance(500))
      if (run.iterations > 200_000) throw new Error(`${label}: CG did not converge`);
    const iterations = run.iterations;
    const solution = run.finish();
    const dofs = solution.displacements;
    const u = (node) => [dofs[6 * node], dofs[6 * node + 1], dofs[6 * node + 2]];

    const owners = new Int32Array(6 * (pool.length / 3)).fill(-1);
    for (const dof of fixedDofs) owners[dof] = 0;
    const reactions = mixed.supportReactions(solution, forces, owners, 1);
    const reaction = { force: [...reactions.slice(0, 3)], moment: [...reactions.slice(3, 6)], centroid: [...reactions.slice(6, 9)] };
    // Equilibrium about the clamp's centroid: reaction moment + applied moment.
    const applied = [0, 0, 0];
    const nodeAt = (n) => [nodes[3 * n], nodes[3 * n + 1], nodes[3 * n + 2]];
    for (let n = 0; n < nodeCount; n++) {
      const f = [forces[6 * n], forces[6 * n + 1], forces[6 * n + 2]];
      if (f.every((v) => v === 0)) continue;
      const r = nodeAt(n).map((v, c) => v - reaction.centroid[c]);
      applied[0] += r[1] * f[2] - r[2] * f[1];
      applied[1] += r[2] * f[0] - r[0] * f[2];
      applied[2] += r[0] * f[1] - r[1] * f[0];
    }

    const vmTets = mixed.vonMisesTets(dofs);
    const vmTris = mixed.vonMisesTris(dofs);
    const centroid = (ids) =>
      [0, 1, 2].map((k) => ids.reduce((s, i) => s + pool[3 * i + k], 0) / ids.length);
    // Von Mises at the element centre averages the stress over the element
    // and hides a peak; at the corners it is the element's own extreme, as
    // the app's nodal results start from it. Both are reported.
    const cornerTets = mixed.stressTensorsTets(dofs);
    const cornerTris = ["top", "bottom"].map((surface) => mixed.stressTensorsTris(dofs, surface));
    const vmCornerTets = fem.tensorVonMises(cornerTets);
    const vmCornerTris = cornerTris.map((tensors) => fem.tensorVonMises(tensors));
    const cornerPeak = (vm, element, corners) => {
      let peak = 0;
      for (let k = 0; k < corners; k++) peak = Math.max(peak, vm[corners * element + k]);
      return peak;
    };
    const peaks = { wall: [0, 0], hook: [0, 0], hookTop: [0, 0], hookAll: [0, 0], plate: [0, 0], shells: [0, 0] };
    const raise = (key, centre, corner) => {
      peaks[key][0] = Math.max(peaks[key][0], centre);
      peaks[key][1] = Math.max(peaks[key][1], corner);
    };
    model.tetBody.forEach((body, e) => {
      const c = centroid([0, 1, 2, 3].map((k) => model.tets[4 * e + k]));
      const corner = cornerPeak(vmCornerTets, e, 4);
      if (body === HOLDER && c[1] > -150 && c[1] < 200) raise("wall", vmTets[e], corner);
      if (body === HOLDER && c[1] < -150) raise("plate", vmTets[e], corner);
      if (body !== HOOK) return;
      raise("hookAll", vmTets[e], corner);
      const offPin = Math.hypot(c[1] - PIN_AXIS.y, c[2] - PIN_AXIS.z) > PIN_AXIS.radius + 8;
      if (c[1] < -222 && offPin) raise("hook", vmTets[e], corner);
      if (c[1] >= -222) raise("hookTop", vmTets[e], corner);
    });
    for (let t = 0; t < facetCount; t++) {
      const c = centroid([0, 1, 2].map((k) => model.triangles[3 * t + k]));
      const corner = Math.max(...vmCornerTris.map((vm) => cornerPeak(vm, t, 3)));
      raise("shells", vmTris[t], corner);
      if (c[1] > -150 && c[1] < 200) raise("wall", vmTris[t], corner);
    }

    const tipNodes = [...new Set(facets(LOAD_FACES[0]).flat())];
    const tip = [0, 1, 2].map((c) => tipNodes.reduce((s, n) => s + u(n)[c], 0) / tipNodes.length);
    let maxU = 0;
    for (let n = 0; n < pool.length / 3; n++) maxU = Math.max(maxU, Math.hypot(...u(n)));

    // A rigid screw's force: what its RBE2 exerts on the hook, the reaction at
    // the hook hole's nodes, along the screw towards the plate.
    const connectorForces = () => {
      const held = new Int32Array(6 * (pool.length / 3)).fill(-1);
      screws.forEach((screw, k) => {
        for (const node of screw.hookNodes) for (let c = 0; c < 3; c++) held[6 * node + c] = k;
      });
      // Per support: force, moment, centroid and the count of held vertices.
      const REACTION_STRIDE = 10;
      const summary = mixed.supportReactions(solution, forces, held, screws.length);
      return screws.map((screw, k) => ({
        screw: screw.name,
        tension: round([0, 1, 2].reduce((sum, c) => sum + summary[REACTION_STRIDE * k + c] * screw.axis[c], 0), 1),
      }));
    };
    // A screw's axial force: E·A·(stretch)/L, exact for a beam element.
    const screwForces = kind === "rigid" ? connectorForces() : screws.map((screw) => {
      const [a, b] = [screw.nodes[0], screw.nodes.at(-1)];
      const axis = point(b).map((v, c) => (v - point(a)[c]) / screw.length);
      const stretch = [0, 1, 2].reduce((s, c) => s + (u(b)[c] - u(a)[c]) * axis[c], 0);
      return {
        screw: screw.name,
        tension: round((SCREW_MATERIAL.young * section.area * stretch) / screw.length, 1),
      };
    });

    // Von Mises at each vertex: the largest of the element corners that meet
    // there (shells: either surface), so a plot shows the peaks the table
    // reports rather than an average that would flatten them.
    const vertexCount = pool.length / 3;
    const nodalVm = new Float64Array(vertexCount);
    for (let e = 0; e < tetCount; e++)
      for (let k = 0; k < 4; k++) {
        const v = model.tets[4 * e + k];
        nodalVm[v] = Math.max(nodalVm[v], vmCornerTets[4 * e + k]);
      }
    // The shells' own, apart from the solids: a wall node the seam joins to
    // a solid takes the solid's corners into nodalVm.
    const shellVm = new Float64Array(vertexCount);
    for (let t = 0; t < facetCount; t++)
      for (let k = 0; k < 3; k++) {
        const v = model.triangles[3 * t + k];
        for (const vm of vmCornerTris) shellVm[v] = Math.max(shellVm[v], vm[3 * t + k]);
        nodalVm[v] = Math.max(nodalVm[v], shellVm[v]);
      }

    const file = `screwed-crane-${kind}-p${order}-${h}mm${engagement === null ? "" : `-e${engagement}mm`}${pinArc === 45 ? "" : `-arc${pinArc}`}`;
    writeFileSync(
      join(here, `${file}.vtu`),
      vtu({ pool, nodes, nodeCount, ends, model, beamElements, dofs, vmTets, vmTris, nodalVm }),
    );
    writeFileSync(join(here, `${file}.png`), picture({ model, dofs, pool }));
    const deformScale = 40 / maxU;
    writeFileSync(
      join(here, `${file}-vm.png`),
      stressPicture({ model, dofs, pool, nodalVm, deformScale, bodies: null, view: [-0.55, -0.35, -1] }),
    );
    for (const [side, view] of [["front", [-0.55, -0.35, -1]], ["back", [0.55, -0.35, 1]]])
      writeFileSync(
        join(here, `${file}-vm-hook-${side}.png`),
        stressPicture({ model, dofs, pool, nodalVm, deformScale, bodies: [HOOK], view }),
      );
    if (facetCount > 0)
      for (const [side, view] of [["front", [-0.55, -0.35, -1]], ["back", [0.55, -0.35, 1]]])
        writeFileSync(
          join(here, `${file}-vm-shells-${side}.png`),
          stressPicture({ model, dofs, pool, nodalVm: shellVm, deformScale, bodies: [], view }),
        );
    solution.free();
    return {
      model: kind,
      order,
      h,
      engagement: engagement ?? "whole hole",
      pinArc,
      tets: tetCount,
      shellFacets: facetCount,
      nodes: nodeCount,
      iterations,
      tip: tip.map((v) => round(v, 4)),
      tipMagnitude: round(Math.hypot(...tip), 4),
      maxDisplacement: round(maxU, 4),
      // [element centre, element corners] in MPa.
      vonMises: Object.fromEntries(
        Object.entries(peaks).map(([key, [centre, corner]]) => [key, [round(centre, 1), round(corner, 1)]]),
      ),
      screws: screwForces,
      reaction: reaction.force.map((v) => round(v, 2)),
      balance: [0, 1, 2].map((c) => Math.round(reaction.moment[c] + applied[c])),
      files: [`${file}.vtu`, `${file}.png`],
    };
  } finally {
    couplings.free();
    mixed.free();
  }
}

// The mesh with face 4 opened between the holder and the hook: every node
// the two bodies share there is copied for the hook, as the app opens a
// removed interface (lib/interfaceSplit.ts).
function openSeat(mesh) {
  const split = fem.splitInterfaces(
    mesh.V.length / 3,
    Uint32Array.from(mesh.tet),
    Uint32Array.from(mesh.body),
    Uint32Array.from(mesh.surfTri),
    Uint32Array.from(mesh.surfFace),
    Uint32Array.from([HOLDER, HOOK]),
    Uint32Array.from([SEAT_FACE]),
  );
  try {
    const copied = split.copiedFrom;
    if (copied.length === 0) throw new Error("face 4 opened no node: the hook was not bonded");
    const V = [...mesh.V];
    for (const from of copied) V.push(mesh.V[3 * from], mesh.V[3 * from + 1], mesh.V[3 * from + 2]);
    return {
      V,
      tet: Array.from(split.tets),
      body: mesh.body,
      surfTri: split.surfaceTriangles,
      surfFace: split.surfaceFaces,
    };
  } finally {
    split.free();
  }
}

// `nodalVm` (one per vertex) on every node of the mesh: a quadratic edge
// node (edge k of `ends` is node vertexCount + k) gets the mean of its two
// ends; a beam node none (0).
function nodalAtNodes(nodalVm, nodeCount, ends) {
  const out = new Float64Array(nodeCount);
  out.set(nodalVm.subarray(0, Math.min(nodalVm.length, nodeCount)));
  for (let k = 0; k < ends.length / 2; k++)
    out[nodalVm.length + k] = 0.5 * (nodalVm[ends[2 * k]] + nodalVm[ends[2 * k + 1]]);
  return Array.from(out);
}

// The bodies whose tets use each pool node.
function poolBodies(model) {
  const bodies = new Map();
  model.tetBody.forEach((body, e) => {
    for (let k = 0; k < 4; k++) {
      const pi = model.tets[4 * e + k];
      if (!bodies.has(pi)) bodies.set(pi, new Set());
      bodies.get(pi).add(body);
    }
  });
  return bodies;
}

// The pin's tie to the hook's eye: the eye's wall (surface A) and the pin's
// surface across the eye's thickness (surface B), both within `--pin-arc` of
// straight down, where the pin bears. The eye is a slot that opens above the
// pin, and the hook's flat sides are no part of the bearing.
function tieSides(mesh) {
  const point = (v) => [mesh.V[3 * v], mesh.V[3 * v + 1], mesh.V[3 * v + 2]];
  const onFace = (face) => {
    const vertices = new Set();
    for (let t = 0; t < mesh.surfFace.length; t++)
      if (mesh.surfFace[t] === face) for (let k = 0; k < 3; k++) vertices.add(mesh.surfTri[3 * t + k]);
    return [...vertices];
  };
  const bodiesOf = new Map();
  for (let e = 0; e < mesh.tet.length / 4; e++)
    for (let k = 0; k < 4; k++) {
      const v = mesh.tet[4 * e + k];
      if (!bodiesOf.has(v)) bodiesOf.set(v, new Set());
      bodiesOf.get(v).add(mesh.body[e]);
    }
  const only = (body) => (v) => bodiesOf.get(v)?.size === 1 && bodiesOf.get(v).has(body);
  const cosArc = Math.cos((pinArc * Math.PI) / 180);
  const bearing = (v) => {
    const [, y, z] = point(v);
    const r = Math.hypot(y - PIN_AXIS.y, z - PIN_AXIS.z);
    return r > 0 && -(y - PIN_AXIS.y) / r >= cosArc - TOLERANCE;
  };
  const eye = onFace(EYE_FACE).filter(only(HOOK));
  if (eye.length === 0) throw new Error(`face ${EYE_FACE} holds no node of the hook alone`);
  const xs = eye.map((v) => point(v)[0]);
  const [near, far] = [Math.min(...xs) - TOLERANCE, Math.max(...xs) + TOLERANCE];
  const verticesA = eye.filter(bearing);
  const verticesB = onFace(PIN_FACE)
    .filter(only(PIN))
    .filter((v) => point(v)[0] >= near && point(v)[0] <= far)
    .filter(bearing);
  if (verticesA.length < 3 || verticesB.length === 0)
    throw new Error(
      `the pin tie within ${pinArc}° of straight down holds ${verticesA.length} eye and ${verticesB.length} pin node(s)`,
    );
  return { verticesA, verticesB };
}

// How a screw grips its hole in the hook. The whole wall: a surface
// coupling over its facets, centred on their area centroid. With
// `--engagement`, the wall from the hole's mouth to that depth, cut exactly
// through the facets the depth crosses (fem.slabAreaShares): a distributing
// coupling weighted by the band's area shares, centred on the band's
// centroid, which lies on the hole's axis however the mesh's facets fall.
function hookGrip(hole, entry, pool, point) {
  const nodes = [...new Set(hole.flat())];
  if (engagement === null)
    return { nodes, kind: DISTRIBUTING_SURFACE, weights: null, centroid: areaCentroid(hole, point) };
  const centre = areaCentroid(hole, point);
  const length = Math.hypot(...centre.map((v, c) => v - entry[c]));
  const axis = centre.map((v, c) => (v - entry[c]) / length);
  const depth = (node) => point(node).reduce((sum, v, c) => sum + (v - entry[c]) * axis[c], 0);
  const mouth = Math.min(...nodes.map(depth));
  const shares = fem.slabAreaShares(
    Float64Array.from(pool),
    Uint32Array.from(hole.flat()),
    Float64Array.from(entry),
    Float64Array.from(axis),
    mouth,
    mouth + engagement,
  );
  const gripped = nodes.filter((node) => shares[node] > 0);
  const weights = gripped.map((node) => shares[node]);
  const total = weights.reduce((sum, w) => sum + w, 0);
  const centroid = [0, 1, 2].map((c) => gripped.reduce((sum, node, k) => sum + weights[k] * point(node)[c], 0) / total);
  return { nodes: gripped, kind: DISTRIBUTING, weights, centroid };
}

function triangleArea([a, b, c]) {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return 0.5 * Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
}

// The area centroid of a face's facets: the point a surface coupling's
// weights (the nodes' area shares) centre on, on linear and quadratic faces.
function areaCentroid(facets, point) {
  const sum = [0, 0, 0];
  let total = 0;
  for (const facet of facets) {
    const corners = facet.map(point);
    const area = triangleArea(corners);
    total += area;
    for (let c = 0; c < 3; c++) sum[c] += (area * (corners[0][c] + corners[1][c] + corners[2][c])) / 3;
  }
  return sum.map((v) => v / total);
}

// The edge node of a quadratic mesh between two vertices, from the model's
// edge list (MixedModel.edgeEnds: edge k is node vertexCount + k).
function edgeLookup(ends, vertexCount) {
  const index = new Map();
  for (let k = 0; k < ends.length / 2; k++) {
    const [lo, hi] = ends[2 * k] < ends[2 * k + 1] ? [ends[2 * k], ends[2 * k + 1]] : [ends[2 * k + 1], ends[2 * k]];
    index.set(lo * vertexCount + hi, vertexCount + k);
  }
  return (a, b) => {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const node = index.get(lo * vertexCount + hi);
    if (node === undefined) throw new Error(`no tet edge between nodes ${a} and ${b}`);
    return node;
  };
}

function roundSection(diameter, poisson) {
  const area = (Math.PI * diameter ** 2) / 4;
  const inertia = (Math.PI * diameter ** 4) / 64;
  const kappa = (6 * (1 + poisson)) / (7 + 6 * poisson);
  return { area, inertia, torsion: 2 * inertia, shearArea: kappa * area };
}

function unit(v) {
  const length = Math.hypot(...v);
  return v.map((x) => x / length);
}

function round(v, digits) {
  return Number(v.toFixed(digits));
}

// The solved model as a VTK unstructured grid: quadratic (or linear) tets,
// shell triangles and screw lines, with the displacement per node and the
// von Mises stress per element.
function vtu({ pool, nodes, nodeCount, ends, model, beamElements, dofs, vmTets, vmTris, nodalVm }) {
  const quadratic = order === 2;
  const vertexCount = pool.length / 3;
  const edgeNode = quadratic ? edgeLookup(ends, vertexCount) : null;
  const cells = [];
  for (let e = 0; e < model.tets.length / 4; e++) {
    const v = [0, 1, 2, 3].map((k) => model.tets[4 * e + k]);
    // VTK_QUADRATIC_TETRA: corners, then edges 01, 12, 02, 03, 13, 23.
    const ids = quadratic
      ? [...v, ...[[0, 1], [1, 2], [0, 2], [0, 3], [1, 3], [2, 3]].map(([i, j]) => edgeNode(v[i], v[j]))]
      : v;
    cells.push({ ids, type: quadratic ? 24 : 10, vm: vmTets[e] });
  }
  for (let t = 0; t < model.triangles.length / 3; t++)
    cells.push({ ids: [0, 1, 2].map((k) => model.triangles[3 * t + k]), type: 5, vm: vmTris[t] });
  for (let b = 0; b < beamElements.length / 2; b++)
    cells.push({ ids: [beamElements[2 * b], beamElements[2 * b + 1]], type: 3, vm: 0 });
  let offset = 0;
  const offsets = cells.map((c) => (offset += c.ids.length));
  const displacement = [];
  for (let n = 0; n < nodeCount; n++) displacement.push(dofs[6 * n], dofs[6 * n + 1], dofs[6 * n + 2]);
  const array = (type, name, values, components = 1) =>
    `<DataArray type="${type}" Name="${name}" NumberOfComponents="${components}" format="ascii">\n${values.join(" ")}\n</DataArray>`;
  return [
    `<?xml version="1.0"?>`,
    `<VTKFile type="UnstructuredGrid" version="1.0" byte_order="LittleEndian" header_type="UInt64">`,
    `<UnstructuredGrid>`,
    `<Piece NumberOfPoints="${nodeCount}" NumberOfCells="${cells.length}">`,
    `<Points>`,
    array("Float64", "Points", Array.from(nodes), 3),
    `</Points>`,
    `<Cells>`,
    array("Int64", "connectivity", cells.flatMap((c) => c.ids)),
    array("Int64", "offsets", offsets),
    array("UInt8", "types", cells.map((c) => c.type)),
    `</Cells>`,
    `<PointData Vectors="Displacement" Scalars="VonMisesCornerMax">`,
    array("Float64", "Displacement", displacement, 3),
    // At a quadratic edge node, the mean of its edge's two vertices.
    array("Float64", "VonMisesCornerMax", nodalAtNodes(nodalVm, nodeCount, ends)),
    `</PointData>`,
    `<CellData Scalars="VonMises">`,
    array("Float64", "VonMises", cells.map((c) => c.vm)),
    `</CellData>`,
    `</Piece>`,
    `</UnstructuredGrid>`,
    `</VTKFile>`,
    ``,
  ].join("\n");
}

// The deformed outer surface coloured by |u|: the tets' boundary faces and
// the shell facets.
// The deformed surface of `bodies` coloured by `nodalVm`, on the range from
// 0 to its largest value there: with null every body and the shells, with []
// the shells alone.
function stressPicture({ model, dofs, pool, nodalVm, deformScale, bodies, view }) {
  const counts = new Map();
  const faces = new Map();
  for (let e = 0; e < model.tets.length / 4; e++) {
    if (bodies !== null && !bodies.includes(model.tetBody[e])) continue;
    const v = [0, 1, 2, 3].map((k) => model.tets[4 * e + k]);
    for (const f of [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]) {
      const tri = f.map((k) => v[k]);
      const key = [...tri].sort((a, b) => a - b).join(",");
      counts.set(key, (counts.get(key) ?? 0) + 1);
      faces.set(key, tri);
    }
  }
  const triangles = [];
  for (const [key, count] of counts) if (count === 1) triangles.push(...faces.get(key));
  if (bodies === null || bodies.length === 0) triangles.push(...model.triangles);
  const vertexCount = pool.length / 3;
  const displacements = [];
  for (let n = 0; n < vertexCount; n++) displacements.push(dofs[6 * n], dofs[6 * n + 1], dofs[6 * n + 2]);
  let max = 0;
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const v of triangles) {
    max = Math.max(max, nodalVm[v]);
    for (let c = 0; c < 3; c++) {
      low[c] = Math.min(low[c], pool[3 * v + c]);
      high[c] = Math.max(high[c], pool[3 * v + c]);
    }
  }
  // Framed on what is drawn: a square a little wider than its largest side.
  const focus = {
    center: [0, 1, 2].map((c) => (low[c] + high[c]) / 2),
    half: 0.65 * Math.max(...[0, 1, 2].map((c) => high[c] - low[c])),
    aspect: 1,
  };
  return renderPng(
    { positions: pool.slice(0, 3 * vertexCount), displacements, scalars: Array.from(nodalVm), triangles },
    { width: 900, view, up: [0, 1, 0], deformScale, range: [0, max], ...(bodies === null ? {} : { focus }) },
  );
}

function picture({ model, dofs, pool }) {
  const counts = new Map();
  const faces = new Map();
  for (let e = 0; e < model.tets.length / 4; e++) {
    const v = [0, 1, 2, 3].map((k) => model.tets[4 * e + k]);
    for (const f of [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]) {
      const tri = f.map((k) => v[k]);
      const key = [...tri].sort((a, b) => a - b).join(",");
      counts.set(key, (counts.get(key) ?? 0) + 1);
      faces.set(key, tri);
    }
  }
  const triangles = [];
  for (const [key, count] of counts) if (count === 1) triangles.push(...faces.get(key));
  triangles.push(...model.triangles);
  const vertexCount = pool.length / 3;
  const positions = pool.slice(0, 3 * vertexCount);
  const displacements = [];
  const scalars = [];
  for (let n = 0; n < vertexCount; n++) {
    const d = [dofs[6 * n], dofs[6 * n + 1], dofs[6 * n + 2]];
    displacements.push(...d);
    scalars.push(Math.hypot(...d));
  }
  const max = Math.max(...scalars);
  return renderPng(
    { positions, displacements, scalars, triangles },
    {
      width: 900,
      view: [-0.55, -0.35, -1],
      up: [0, 1, 0],
      deformScale: 40 / max,
      range: [0, max],
    },
  );
}
