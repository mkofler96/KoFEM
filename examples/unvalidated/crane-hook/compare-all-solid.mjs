// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The crane hook solved twice on one Netgen mesh (KOF-396): as shell + solid,
// the setup generate-crane-shell.mjs builds (the holder's thin walls collapsed
// to shells, its bottom plate, the hook and the pin solid), and all-solid,
// every holder tetrahedron kept. Everything else is shared: the mesh, the
// materials (steel holder and pin, aluminium hook), the clamp on CAD face 7,
// 2 kN in −y over the pin's end faces 66 and 67, and the pin-to-hook tie,
// built by the same distributing couplings in both. So the difference between
// the two is the shell idealisation and its seam to the bottom plate.
//
// For each model it prints, as one JSON line:
//
//   tip       mean displacement of the pin's outboard end face (CAD face 66)
//   wallVm    peak von Mises in the holder walls, 60 mm and more from the
//             clamp and from the bottom plate (y from −150 to 200 mm)
//   hookVm    peak von Mises in the hook, below its joint to the plate and
//             8 mm or more off the pin
//   sway      mean x-displacement of the holder at y = 0 and at the plate:
//             the channel bending under its eccentric axial load
//   balance   the clamp's reaction moment plus the applied load's moment
//             about the clamp, which equilibrium makes zero (N·mm)
//
//   cd web && bun ../examples/unvalidated/crane-hook/compare-all-solid.mjs <h mm> [<h mm> …]
//
// Not run by CI: the hook is not validated (README.md).

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { solveCoupledInRust } from "../../../web/src/lib/solve/coupledRust.ts";
import { distributeSurfaceLoad } from "../../../web/src/lib/solveLoads.ts";
import { rustFem } from "../../validation/lib/solver.mjs";
import {
  loadEngine,
  meshStep,
  extractThinWallShells,
  shellWallTets,
} from "../../shell-coupling/lib.mjs";
import {
  buildCoupledModel,
  dropCouplingsOnFixedNodes,
} from "../../../web/src/lib/shellize.ts";

const here = dirname(fileURLToPath(import.meta.url));
const STEP = join(here, "../../../test_files/full-crane-hook.step");
const STEEL = { young_modulus: 210000, poisson_ratio: 0.3 };
const ALUMINIUM = { young_modulus: 70000, poisson_ratio: 0.33 };
// Body 1 holder (steel), 2 hook (aluminium), 3 pin (steel), as in
// generate-crane-shell.mjs; values index SOLID_MATERIALS from 1.
const MATERIAL_OF_BODY = { 1: 1, 2: 2, 3: 1 };
const CLAMP_FACE = 7;
const LOAD_FACES = [66, 67];
const TOTAL_LOAD = [0, -2000, 0];
const TIE_FACES = [22, 24, 47, 65];
// The pin's axis: y = −277.5, z = 0 (CAD faces 65 to 67).
const PIN_AXIS = { y: -277.5, z: 0, radius: 12.5 };

const NO_SHELLS = {
  walls: [],
  shellBody: -1,
  shellVerts: [],
  shellTris: [],
  shellThk: [],
  shellSrc: [],
  shellTriSrc: [],
};

const sizes = process.argv.slice(2).map(Number);
if (sizes.length === 0 || !sizes.every((h) => h > 0))
  throw new Error(
    "usage: compare-all-solid.mjs <max element size mm> [<max element size mm> …]",
  );

const engine = await loadEngine();
const fem = await rustFem();

for (const h of sizes)
  for (const kind of ["shell + solid", "all-solid"])
    console.log(JSON.stringify(await solve(h, kind)));

async function solve(h, kind) {
  const mesh = meshStep(engine, STEP, { maxElementSize: h });
  const shells =
    kind === "shell + solid" ? extractThinWallShells(mesh) : NO_SHELLS;
  const model = buildCoupledModel(mesh, shells, shellWallTets(mesh, shells), {
    ties: [{ name: "Tie1", ...tieSides(mesh), maxSeparation: Infinity }],
  });
  const pool = model.pool;
  const point = (pi) => [pool[3 * pi], pool[3 * pi + 1], pool[3 * pi + 2]];
  // The pool nodes of a CAD face's surface triangles. On the shell model the
  // clamp face's wall triangles lost their tetrahedra to the shells, so only
  // triangles whose vertices all stayed solid are kept; any other face must
  // be solid throughout.
  const facesOf = (face, { solidOnly = false } = {}) => {
    const facets = [];
    for (let t = 0; t < mesh.surfFace.length; t++) {
      if (mesh.surfFace[t] !== face) continue;
      const facet = [0, 1, 2].map((k) =>
        model.solidPool.get(mesh.surfTri[3 * t + k]),
      );
      if (facet.every((pi) => pi !== undefined)) facets.push(facet);
      else if (!solidOnly)
        throw new Error(
          `${kind} at ${h} mm: a triangle of CAD face ${face} has a vertex outside the solid`,
        );
    }
    return facets;
  };

  // The clamp: every DOF of the shell nodes of face-7 facets, and the
  // translations of the solid nodes on face 7.
  const fixed = [];
  const shellClamped = new Set();
  for (let t = 0; t < shells.shellTris.length / 3; t++)
    if (shells.shellTriSrc[t] === CLAMP_FACE)
      for (let k = 0; k < 3; k++) shellClamped.add(shells.shellTris[3 * t + k]);
  for (const s of shellClamped)
    for (let c = 0; c < 6; c++) fixed.push(6 * model.shellPool[s] + c);
  for (const pi of new Set(facesOf(CLAMP_FACE, { solidOnly: true }).flat()))
    for (let c = 0; c < 3; c++) fixed.push(6 * pi + c);

  // The load: one uniform traction over both end faces, as the app applies
  // a force group (rebuildSurfaceLoads).
  const nodal = new Map();
  distributeSurfaceLoad(
    {
      type: "force",
      force: TOTAL_LOAD,
      faces: LOAD_FACES.flatMap(facesOf),
      name: "Load",
    },
    point,
    (pi) => {
      if (!nodal.has(pi)) nodal.set(pi, { force: [0, 0, 0], moment: [0, 0, 0] });
      return nodal.get(pi);
    },
    // Facet loads only: no edge for a drilling moment.
    [],
  );
  const loadDofs = [],
    loadValues = [];
  for (const [pi, { force }] of nodal)
    for (let c = 0; c < 3; c++)
      if (force[c] !== 0) {
        loadDofs.push(6 * pi + c);
        loadValues.push(force[c]);
      }

  const coupling = dropCouplingsOnFixedNodes(model.coupling, fixed);
  const owners = new Int32Array((6 * pool.length) / 3).fill(-1);
  for (const dof of fixed) owners[dof] = 0;
  const result = await solveCoupledInRust(
    fem,
    {
      mesh: {
        vertices: Float64Array.from(pool),
        tets: Int32Array.from(model.tets),
        triangles: Int32Array.from(model.triangles),
        thicknesses: Float64Array.from(model.thicknesses),
        attributes: Int32Array.from(
          model.tetBody.map((body) => MATERIAL_OF_BODY[body]),
        ),
      },
      coupling: {
        ref: Int32Array.from(coupling.ref),
        offsets: Int32Array.from(coupling.offsets),
        solid: Int32Array.from(coupling.solid),
        mpc: Int32Array.from(coupling.mpc),
        dof_mask: Int32Array.from(coupling.ref, () => 0b111111),
        ...(coupling.weights
          ? { weights: Float64Array.from(coupling.weights) }
          : {}),
        relaxation: 1.0,
      },
      bcs: {
        fixed_dofs: Int32Array.from(fixed),
        prescribed_dofs: new Int32Array(0),
        prescribed_vals: new Float64Array(0),
        load_dofs: Int32Array.from(loadDofs),
        load_vals: Float64Array.from(loadValues),
      },
      elementOrder: 1,
      matJson: JSON.stringify({ solid: [STEEL, ALUMINIUM], shell: STEEL }),
    },
    "amg",
    undefined,
    () => {
      throw new Error(`${kind} at ${h} mm: the CG iteration budget ran out`);
    },
    () => {},
    { owners, supports: 1 },
  );
  const u = result.displacements;
  const disp = (pi) => [u[3 * pi], u[3 * pi + 1], u[3 * pi + 2]];

  // The holder's nodes: its tetrahedra's and every shell node.
  const holder = new Set(model.shellPool);
  model.tetBody.forEach((body, e) => {
    if (body === 1)
      for (let k = 0; k < 4; k++) holder.add(model.tets[4 * e + k]);
  });
  const meanUx = (lo, hi) => {
    let sum = 0,
      count = 0;
    for (const pi of holder) {
      const y = pool[3 * pi + 1];
      if (y >= lo && y <= hi) {
        sum += u[3 * pi];
        count++;
      }
    }
    return sum / count;
  };

  const centroid = (ids) =>
    [0, 1, 2].map((k) => ids.reduce((s, i) => s + pool[3 * i + k], 0) / ids.length);
  let wallVm = 0,
    hookVm = 0;
  model.tetBody.forEach((body, e) => {
    const c = centroid([0, 1, 2, 3].map((k) => model.tets[4 * e + k]));
    const vm = result.von_mises_tets[e];
    if (body === 1 && c[1] > -150 && c[1] < 200) wallVm = Math.max(wallVm, vm);
    const offPin =
      Math.hypot(c[1] - PIN_AXIS.y, c[2] - PIN_AXIS.z) > PIN_AXIS.radius + 8;
    if (body === 2 && c[1] < -222 && offPin) hookVm = Math.max(hookVm, vm);
  });
  for (let t = 0; t < model.triangles.length / 3; t++) {
    const c = centroid([0, 1, 2].map((k) => model.triangles[3 * t + k]));
    if (c[1] > -150 && c[1] < 200)
      wallVm = Math.max(wallVm, result.von_mises_tris[t]);
  }

  const tipNodes = new Set(facesOf(LOAD_FACES[0]).flat());
  const tip = [0, 1, 2].map(
    (c) => [...tipNodes].reduce((s, pi) => s + disp(pi)[c], 0) / tipNodes.size,
  );

  // Equilibrium about the clamp's centroid.
  const reaction = result.reactions.supports[0];
  const applied = [0, 0, 0];
  loadDofs.forEach((dof, k) => {
    const r = point(Math.floor(dof / 6)).map((v, c) => v - reaction.centroid[c]);
    const f = [0, 0, 0];
    f[dof % 6] = loadValues[k];
    applied[0] += r[1] * f[2] - r[2] * f[1];
    applied[1] += r[2] * f[0] - r[0] * f[2];
    applied[2] += r[0] * f[1] - r[1] * f[0];
  });

  const round = (v, digits) => Number(v.toFixed(digits));
  return {
    model: kind,
    h,
    tets: model.tets.length / 4,
    shellFacets: model.triangles.length / 3,
    tip: tip.map((v) => round(v, 4)),
    tipMagnitude: round(Math.hypot(...tip), 4),
    wallVm: round(wallVm, 1),
    hookVm: round(hookVm, 1),
    sway: { y0: round(meanUx(-5, 5), 4), plate: round(meanUx(-215.1, -209.9), 4) },
    balance: [0, 1, 2].map((c) => Math.round(reaction.moment[c] + applied[c])),
  };
}

// The tied interface as mesh vertex indices, split by the body that owns
// them (generate-crane-shell.mjs): vertices both bodies share are joined
// already.
function tieSides(mesh) {
  const tied = new Set();
  for (let t = 0; t < mesh.surfFace.length; t++)
    if (TIE_FACES.includes(mesh.surfFace[t]))
      for (let k = 0; k < 3; k++) tied.add(mesh.surfTri[3 * t + k]);
  const bodiesOf = new Map();
  for (let e = 0; e < mesh.tet.length / 4; e++)
    for (let k = 0; k < 4; k++) {
      const v = mesh.tet[4 * e + k];
      if (!bodiesOf.has(v)) bodiesOf.set(v, new Set());
      bodiesOf.get(v).add(mesh.body[e]);
    }
  const sides = new Map();
  for (const v of tied) {
    const bodies = bodiesOf.get(v);
    if (!bodies || bodies.size !== 1) continue;
    const [body] = bodies;
    if (!sides.has(body)) sides.set(body, []);
    sides.get(body).push(v);
  }
  const [verticesA, verticesB] = [...sides.values()].sort(
    (a, b) => b.length - a.length,
  );
  if (!verticesA || !verticesB)
    throw new Error(
      `the tie faces ${TIE_FACES.join(", ")} do not split into two bodies`,
    );
  return { verticesA, verticesB };
}
