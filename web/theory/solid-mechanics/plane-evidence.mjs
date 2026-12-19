// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Solve the plane stress and plane strain article's worked examples through
// the app's 2D path (solvePlaneInRust, the Rust module in WebAssembly) and
// compare them with the committed record; never transcribe measured values
// into the article. --report records a new snapshot.
//
//   bun theory/solid-mechanics/plane-evidence.mjs            # check (from web/)
//   bun theory/solid-mechanics/plane-evidence.mjs --report   # record
//
// The cases are the Kirsch and Lamé models of the Rust solver's own tests
// (crates/kofem-fem/tests/plane_analytical.rs and its plane_support mesh
// fixture), rebuilt here on the same structured meshes, plus the same
// cylinder at Poisson's ratios approaching 0.5 for the locking section, and
// the Kirsch peak read by each nodal averaging for the results chapter. The
// quadratic triangles on the arcs have their mid-side nodes on the circles,
// as the app places them on a curved CAD edge (KOF-635).
// The meshes (plane-meshes.mjs) are built in JavaScript because the Theory
// Guide's evidence programs run in node against the shipped module and its
// TypeScript driver; there is no Rust entry point that builds a test mesh
// for them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { femModuleId } from "../../../examples/validation/lib/provenance.mjs";
import { rustFem } from "../../../examples/validation/lib/solver.mjs";
import {
  PLANE_STRESS_STRIDE,
  solvePlaneInRust,
} from "../../src/lib/solve/planeRust.ts";
import {
  kirschArcForce,
  kirschDisplacement,
  kirschReference,
  lameReference,
} from "./plane-formulas.mjs";
import { quarterAnnulus, rectangle } from "./plane-meshes.mjs";
import { loadPlaneRecord, planeRecordUrl } from "./plane-record.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const report = process.argv.includes("--report");
const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

// Steel in N, mm, MPa, as in the Rust tests.
const YOUNG = 210000;
const POISSON = 0.3;
const THICKNESS = 5;

// A plane whose axes are not global axes, as in the Rust tests, so the
// projection onto the plane's (u, v) frame is exercised too.
const FRAME = {
  origin: [10, -20, 5],
  u: [Math.SQRT1_2, Math.SQRT1_2, 0],
  v: [-0.5, 0.5, Math.SQRT1_2],
  normal: [0.5, -0.5, Math.SQRT1_2],
};
const embed = (points) =>
  points.flatMap(([alongU, alongV]) =>
    [0, 1, 2].map(
      (axis) =>
        FRAME.origin[axis] + alongU * FRAME.u[axis] + alongV * FRAME.v[axis],
    ),
  );

const fem = await rustFem();
const quiet = () => undefined;
// The Rust tests' iteration cap. Nearly incompressible plane strain is badly
// conditioned and needs far more than the app's default budget; a run that
// still needs more is a failure of this record, not a reason to continue.
const ITERATION_LIMIT = 200000;
const refuseMore = async () => {
  throw new Error(
    `a 2D solve did not converge in ${ITERATION_LIMIT} iterations`,
  );
};

async function solve(grid, idealisation, order, poisson, edgeGroups, rest) {
  return solvePlaneInRust(
    fem,
    {
      idealisation,
      thickness: THICKNESS,
      elementOrder: order,
      frame: FRAME,
      mesh: {
        vertices: embed(grid.points),
        triangles: grid.triangles,
        edgeMidpoints: grid.curvePoints.map(({ a, b, point }) => ({
          a,
          b,
          point: embed([point]),
        })),
        materialOfTriangle: new Array(grid.triangles.length / 3).fill(0),
      },
      materials: [{ young_modulus: YOUNG, poisson_ratio: poisson }],
      edgeGroups: edgeGroups.map((edges) => ({ edges })),
      ...rest,
    },
    ITERATION_LIMIT,
    refuseMore,
    quiet,
  );
}

// The stress state at a vertex: the mean of the corner states of the
// triangles that meet there, as the Rust tests and the app's nodal field.
function nodalState(grid, result, vertex) {
  const sum = new Array(PLANE_STRESS_STRIDE).fill(0);
  let count = 0;
  for (let t = 0; t < grid.triangles.length / 3; t++)
    for (let corner = 0; corner < 3; corner++)
      if (grid.triangles[3 * t + corner] === vertex) {
        const at = PLANE_STRESS_STRIDE * (3 * t + corner);
        for (let k = 0; k < PLANE_STRESS_STRIDE; k++)
          sum[k] += result.cornerStress[at + k];
        count++;
      }
  if (count === 0) throw new Error(`Vertex ${vertex} is in no triangle`);
  const [sxx, syy, txy, szz, ezz] = sum.map((value) => value / count);
  return { sxx, syy, txy, szz, ezz };
}

// ── Kirsch: a hole of radius a in a plate under remote tension S ──────────
const KIRSCH = { hole: 10, outer: 100, tension: 100, grading: 12 };

const kirschLoad = { ...KIRSCH, young: YOUNG, poisson: POISSON };

async function solveKirsch(order, radial, around) {
  const grid = quarterAnnulus(
    KIRSCH.hole,
    KIRSCH.outer,
    radial,
    around,
    KIRSCH.grading,
  );
  // The outer arc carries the exact Kirsch traction, one total force per
  // edge (integrated in θ, times the thickness), so the only error left is
  // the discretisation's.
  const angleOf = (vertex) => {
    const [u, v] = grid.points[vertex];
    return Math.atan2(v, u);
  };
  const edgeGroups = [grid.theta0, grid.theta90];
  const loads = [];
  for (const edge of grid.outerArc) {
    const [first, second] = edge.map(angleOf);
    const total = kirschArcForce(
      kirschLoad,
      KIRSCH.outer,
      first,
      second,
      THICKNESS,
    );
    edgeGroups.push([edge]);
    loads.push({ group: edgeGroups.length - 1, kind: "force", force: total });
  }
  const result = await solve(grid, "plane_stress", order, POISSON, edgeGroups, {
    supports: [
      { group: 0, uy: 0 },
      { group: 1, ux: 0 },
    ],
    loads,
  });
  return { grid, result };
}

async function kirsch(order, radial, around) {
  const { grid, result } = await solveKirsch(order, radial, around);
  // σθθ = σuu at θ = 90°, σvv at θ = 0.
  const peak = nodalState(grid, result, grid.vertexAt([0, KIRSCH.hole]));
  const trough = nodalState(grid, result, grid.vertexAt([KIRSCH.hole, 0]));
  let worst = 0;
  let largest = 0;
  const vertices = result.nodeCoordinates.length / 3;
  for (let node = 0; node < vertices; node++) {
    const [u, v] = [
      result.displacements[2 * node],
      result.displacements[2 * node + 1],
    ];
    const at = [0, 1, 2].map(
      (axis) => result.nodeCoordinates[3 * node + axis] - FRAME.origin[axis],
    );
    const x = at.reduce((sum, value, axis) => sum + value * FRAME.u[axis], 0);
    const y = at.reduce((sum, value, axis) => sum + value * FRAME.v[axis], 0);
    const [radius, angle] = [Math.hypot(x, y), Math.atan2(y, x)];
    const [ur, ut] = kirschDisplacement(kirschLoad, radius, angle);
    const exact = [
      ur * Math.cos(angle) - ut * Math.sin(angle),
      ur * Math.sin(angle) + ut * Math.cos(angle),
    ];
    largest = Math.max(largest, Math.hypot(...exact));
    worst = Math.max(worst, Math.hypot(u - exact[0], v - exact[1]));
  }
  return {
    order,
    cells: [radial, around],
    triangles: grid.triangles.length / 3,
    dofs: result.displacements.length,
    hoopAtTop: peak.sxx,
    hoopAtSide: trough.syy,
    ezzAtTop: peak.ezz,
    szzAtTop: peak.szz,
    displacementError: worst / largest,
  };
}

// σθθ at the top of the hole, (0, a), as the plotted field reads it: the
// corner states taken to the nodes by the app's own averaging
// (kofem_fem::element_nodal_field), Average or Patch recovery.
async function kirschRecovery(order, radial, around) {
  const { grid, result } = await solveKirsch(order, radial, around);
  const corners = grid.triangles.length;
  const hoop = Float64Array.from(
    { length: corners },
    (_, k) => result.cornerStress[PLANE_STRESS_STRIDE * k],
  );
  const top = grid.triangles.indexOf(grid.vertexAt([0, KIRSCH.hole]));
  const read = (method) =>
    fem.elementNodalField(
      Float64Array.from(embed(grid.points)),
      new Uint32Array(),
      4,
      new Uint32Array(),
      Uint32Array.from(grid.triangles),
      new Float64Array(corners / 3).fill(THICKNESS),
      new Uint32Array(corners / 3),
      hoop,
      method,
      1,
      true,
      order,
    )[top];
  return {
    order,
    cells: [radial, around],
    dofs: result.displacements.length,
    hoopAtTopMean: read("mean"),
    hoopAtTopPatch: read("patch"),
  };
}

// ── Lamé: a thick cylinder a ≤ r ≤ b under internal pressure p ────────────
const LAME = { inner: 50, outer: 100, pressure: 10, grading: 3 };
const LOCKING_POISSON = [0.3, 0.45, 0.49, 0.499, 0.4999];

async function lame(idealisation, order, radial, around, poisson) {
  const grid = quarterAnnulus(
    LAME.inner,
    LAME.outer,
    radial,
    around,
    LAME.grading,
  );
  const result = await solve(
    grid,
    idealisation,
    order,
    poisson,
    [grid.theta0, grid.theta90, grid.inner],
    {
      supports: [
        { group: 0, uy: 0 },
        { group: 1, ux: 0 },
      ],
      loads: [{ group: 2, kind: "pressure", pressure: LAME.pressure }],
    },
  );
  // At (a, 0): σθθ = σvv, σrr = σuu, ur = ux.
  const bore = grid.vertexAt([LAME.inner, 0]);
  const state = nodalState(grid, result, bore);
  return {
    idealisation,
    order,
    poisson,
    cells: [radial, around],
    triangles: grid.triangles.length / 3,
    dofs: result.displacements.length,
    hoop: state.syy,
    radial: state.sxx,
    szz: state.szz,
    ezz: state.ezz,
    ur: result.displacements[2 * bore],
  };
}

// ── A cantilever strip in plane strain, for volumetric locking ───────────
// The strip of crates/kofem-fem/tests/plane_strain_strip.rs: L × h, clamped
// at x = 0, a total shear force at x = L.
const STRIP = { length: 100, height: 10, load: -2000 };

async function strip(order, nx, ny, poisson, diagonals = "alternating") {
  const grid = rectangle(nx, ny, STRIP.length, STRIP.height, diagonals);
  const result = await solve(
    grid,
    "plane_strain",
    order,
    poisson,
    [grid.left, grid.right],
    {
      supports: [{ group: 0, ux: 0, uy: 0 }],
      loads: [{ group: 1, kind: "force", force: [0, STRIP.load] }],
    },
  );
  return {
    order,
    poisson,
    diagonals,
    cells: [nx, ny],
    triangles: grid.triangles.length / 3,
    dofs: result.displacements.length,
    tipDeflection: result.displacements[2 * grid.tip + 1],
  };
}

const record = {
  material: { young: YOUNG, poisson: POISSON, thickness: THICKNESS },
  kirsch: {
    ...KIRSCH,
    // The refined meshes of the Rust test, then the quadratic coarse-to-fine
    // series of its convergence test.
    runs: [
      await kirsch(2, 24, 32),
      await kirsch(1, 96, 128),
      await kirsch(2, 6, 8),
      await kirsch(2, 12, 16),
    ],
  },
  // Linear and quadratic triangles on the same nodes (linear 2n × 2m cells,
  // quadratic n × m), each read by the corner mean and by patch recovery.
  recovery: { runs: [] },
  lame: {
    ...LAME,
    runs: [
      await lame("plane_strain", 2, 16, 32, POISSON),
      await lame("plane_strain", 1, 32, 64, POISSON),
      await lame("plane_stress", 2, 16, 32, POISSON),
    ],
  },
  // The cylinder under plane strain as ν approaches ½ (linear 32 × 64 and
  // quadratic 16 × 32: the same 33 × 65 nodes), and the cantilever strip on
  // linear 40 × 8 cells (alternating and uniform diagonals) and quadratic
  // 20 × 4 cells, all with the same 41 × 9 nodes, and a quadratic 80 × 8
  // strip as the reference for each ν.
  locking: { ...STRIP, cylinder: [], strip: [] },
};
for (const [radial, around] of [
  [6, 8],
  [12, 16],
  [24, 32],
  [48, 64],
])
  record.recovery.runs.push(
    await kirschRecovery(1, 2 * radial, 2 * around),
    await kirschRecovery(2, radial, around),
  );
for (const poisson of LOCKING_POISSON) {
  record.locking.cylinder.push(
    await lame("plane_strain", 1, 32, 64, poisson),
    await lame("plane_strain", 2, 16, 32, poisson),
  );
  record.locking.strip.push(
    await strip(1, 40, 8, poisson),
    await strip(1, 40, 8, poisson, "uniform"),
    await strip(2, 20, 4, poisson),
    await strip(2, 80, 8, poisson),
  );
}

// Sanity of the record itself, before it is compared or written: the
// refined runs meet the Rust test's tolerances.
const relative = (measured, reference) =>
  Math.abs(measured - reference) / Math.abs(reference);
const [kirschQuadratic, kirschLinear] = record.kirsch.runs;
const kirschExact = kirschReference(kirschLoad);
assert.ok(relative(kirschQuadratic.hoopAtTop, kirschExact.hoopAtTop) < 0.02);
assert.ok(relative(kirschQuadratic.hoopAtSide, kirschExact.hoopAtSide) < 0.02);
assert.ok(relative(kirschLinear.hoopAtTop, kirschExact.hoopAtTop) < 0.03);
assert.ok(relative(kirschLinear.hoopAtSide, kirschExact.hoopAtSide) < 0.06);
const lameExact = lameReference({ ...LAME, young: YOUNG, poisson: POISSON });
for (const run of record.lame.runs) {
  const tolerance = run.order === 2 ? 0.01 : 0.03;
  assert.ok(relative(run.hoop, lameExact.hoop) < tolerance, "Lamé σθθ");
  assert.ok(relative(run.radial, lameExact.radial) < tolerance, "Lamé σrr");
}

/** Every number in the record, by its path. */
function flatten(value, path = "", out = new Map()) {
  if (typeof value === "number") out.set(path, value);
  else if (Array.isArray(value))
    value.forEach((v, i) => flatten(v, `${path}[${i}]`, out));
  else if (value && typeof value === "object")
    for (const [key, v] of Object.entries(value))
      flatten(v, path ? `${path}.${key}` : key, out);
  return out;
}

if (!report) {
  const committed = loadPlaneRecord();
  const expected = flatten({
    material: committed.material,
    kirsch: committed.kirsch,
    recovery: committed.recovery,
    lame: committed.lame,
    locking: committed.locking,
  });
  const actual = flatten(record);
  const problems = [];
  for (const [path, value] of expected) {
    const now = actual.get(path);
    // CG stops at ‖f − K·u‖/‖f‖ ≤ 1e-10 on the same meshes, so repeated runs
    // agree far inside this; a changed element or load moves them far
    // outside it.
    if (
      now === undefined ||
      Math.abs(now - value) > 1e-6 * Math.max(1e-6, Math.abs(value))
    )
      problems.push(`${path}: recorded ${value}, now ${now}`);
  }
  for (const path of actual.keys())
    if (!expected.has(path)) problems.push(`${path}: not in the record`);
  if (problems.length > 0) {
    console.error(
      `The 2D worked examples no longer match public/theory/plane.json:\n  ${problems.slice(0, 20).join("\n  ")}\nInvestigate the change; record a new snapshot with --report only once it is understood.`,
    );
    process.exit(1);
  }
  console.log(
    `2D worked examples match their record (${expected.size} numbers).`,
  );
  process.exit(0);
}

writeFileSync(
  planeRecordUrl,
  `${JSON.stringify(
    {
      sourceRevision: git("rev-parse", "HEAD"),
      femModule: femModuleId(),
      recordedAt: new Date().toISOString(),
      ...record,
    },
    null,
    2,
  )}\n`,
);
console.log(`Recorded ${fileURLToPath(planeRecordUrl)}.`);
