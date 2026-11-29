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
// cylinder at Poisson's ratios approaching 0.5 for the locking section.
// The meshes are built in JavaScript because the Theory Guide's evidence
// programs run in node against the shipped module and its TypeScript driver;
// there is no Rust entry point that builds a test mesh for them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { femModuleId } from "../../../examples/validation/lib/provenance.mjs";
import { rustFem } from "../../../examples/validation/lib/solver.mjs";
import {
  PLANE_STRESS_STRIDE,
  solvePlaneInRust,
} from "../../src/lib/solve/planeRust.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const recordFile = new URL("../../public/theory/plane.json", import.meta.url);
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

// Quarter annulus a ≤ r ≤ b, 0 ≤ θ ≤ 90°, of `radial` × `around` cells,
// graded geometrically towards r = a (outermost over innermost cell =
// `grading`), each cell split in two with alternating diagonals: the
// quarter_annulus fixture of the Rust tests.
function quarterAnnulus(inner, outer, radial, around, grading) {
  const ratio = grading ** (1 / Math.max(radial - 1, 1));
  const first =
    Math.abs(ratio - 1) < 1e-12
      ? (outer - inner) / radial
      : ((outer - inner) * (ratio - 1)) / (ratio ** radial - 1);
  const radii = [inner];
  for (let k = 0; k < radial; k++) radii.push(radii[k] + first * ratio ** k);
  radii[radial] = outer;
  const points = [];
  for (const radius of radii)
    for (let i = 0; i <= around; i++) {
      const angle = ((Math.PI / 2) * i) / around;
      points.push([radius * Math.cos(angle), radius * Math.sin(angle)]);
    }
  const id = (i, j) => j * (around + 1) + i;
  const triangles = [];
  for (let j = 0; j < radial; j++)
    for (let i = 0; i < around; i++) {
      const [lowLeft, lowRight] = [id(i, j), id(i + 1, j)];
      const [highRight, highLeft] = [id(i + 1, j + 1), id(i, j + 1)];
      triangles.push(
        ...((i + j) % 2 === 0
          ? [lowLeft, lowRight, highRight, lowLeft, highRight, highLeft]
          : [lowLeft, lowRight, highLeft, lowRight, highRight, highLeft]),
      );
    }
  const range = (count) => Array.from({ length: count }, (_, k) => k);
  return {
    points,
    triangles,
    // θ = 0 (y = 0), θ = 90° (x = 0), the bore and the outer arc.
    theta0: range(radial).map((j) => [id(0, j), id(0, j + 1)]),
    theta90: range(radial).map((j) => [id(around, j), id(around, j + 1)]),
    inner: range(around).map((i) => [id(i, 0), id(i + 1, 0)]),
    outerArc: range(around).map((i) => [id(i, radial), id(i + 1, radial)]),
    vertexAt: ([u, v]) => {
      const index = points.findIndex(
        (p) => Math.abs(p[0] - u) < 1e-9 && Math.abs(p[1] - v) < 1e-9,
      );
      if (index < 0) throw new Error(`No vertex at (${u}, ${v})`);
      return index;
    },
  };
}

// A `width` × `height` rectangle from (0, 0) of nx × ny cells: split as the
// annulus with alternating diagonals (the rectangle fixture of the Rust
// tests, undistorted), or with every cell cut along the same diagonal.
function rectangle(nx, ny, width, height, diagonals) {
  const points = [];
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++)
      points.push([(width * i) / nx, (height * j) / ny]);
  const id = (i, j) => j * (nx + 1) + i;
  const triangles = [];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [lowLeft, lowRight] = [id(i, j), id(i + 1, j)];
      const [highRight, highLeft] = [id(i + 1, j + 1), id(i, j + 1)];
      triangles.push(
        ...(diagonals === "uniform" || (i + j) % 2 === 0
          ? [lowLeft, lowRight, highRight, lowLeft, highRight, highLeft]
          : [lowLeft, lowRight, highLeft, lowRight, highRight, highLeft]),
      );
    }
  const range = (count) => Array.from({ length: count }, (_, k) => k);
  return {
    points,
    triangles,
    left: range(ny).map((j) => [id(0, j), id(0, j + 1)]),
    right: range(ny).map((j) => [id(nx, j), id(nx, j + 1)]),
    tip: id(nx, Math.floor(ny / 2)),
  };
}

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
  const result = await solvePlaneInRust(
    fem,
    {
      idealisation,
      thickness: THICKNESS,
      elementOrder: order,
      frame: FRAME,
      mesh: {
        vertices: embed(grid.points),
        triangles: grid.triangles,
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
  return result;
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

function kirschStress(radius, angle) {
  const ratio = (KIRSCH.hole / radius) ** 2;
  const half = KIRSCH.tension / 2;
  const [sin, cos] = [Math.sin(2 * angle), Math.cos(2 * angle)];
  return [
    half * (1 - ratio) + half * (1 - 4 * ratio + 3 * ratio * ratio) * cos,
    half * (1 + ratio) - half * (1 + 3 * ratio * ratio) * cos,
    -half * (1 + 2 * ratio - 3 * ratio * ratio) * sin,
  ];
}

function kirschDisplacement(radius, angle) {
  const mu = YOUNG / (2 * (1 + POISSON));
  const kappa = (3 - POISSON) / (1 + POISSON);
  const scale = KIRSCH.tension / (4 * mu);
  const [a2, a4] = [KIRSCH.hole ** 2, KIRSCH.hole ** 4];
  const [sin, cos] = [Math.sin(2 * angle), Math.cos(2 * angle)];
  return [
    scale *
      (radius * ((kappa - 1) / 2 + cos) +
        (a2 / radius) * (1 + (1 + kappa) * cos) -
        (a4 / radius ** 3) * cos),
    scale * (((1 - kappa) * a2) / radius - radius - a4 / radius ** 3) * sin,
  ];
}

// 5-point Gauss–Legendre on [−1, 1].
const GAUSS5 = [
  [0, 0.5688888888888889],
  [-0.538469310105683, 0.4786286704993665],
  [0.538469310105683, 0.4786286704993665],
  [-0.906179845938664, 0.2369268850561891],
  [0.906179845938664, 0.2369268850561891],
];

async function kirsch(order, radial, around) {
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
    const half = (second - first) / 2;
    const total = [0, 0];
    for (const [abscissa, weight] of GAUSS5) {
      const angle = first + half * (1 + abscissa);
      const [srr, , srt] = kirschStress(KIRSCH.outer, angle);
      const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
      const traction = [srr * cos - srt * sin, srr * sin + srt * cos];
      for (const k of [0, 1])
        total[k] +=
          weight * traction[k] * KIRSCH.outer * Math.abs(half) * THICKNESS;
    }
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
    const [ur, ut] = kirschDisplacement(radius, angle);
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
assert.ok(relative(kirschQuadratic.hoopAtTop, 3 * KIRSCH.tension) < 0.02);
assert.ok(relative(kirschQuadratic.hoopAtSide, -KIRSCH.tension) < 0.02);
assert.ok(relative(kirschLinear.hoopAtTop, 3 * KIRSCH.tension) < 0.03);
assert.ok(relative(kirschLinear.hoopAtSide, -KIRSCH.tension) < 0.06);
const lameA =
  (LAME.pressure * LAME.inner ** 2) / (LAME.outer ** 2 - LAME.inner ** 2);
const lameB = lameA * LAME.outer ** 2;
const lameHoop = lameA + lameB / LAME.inner ** 2;
for (const run of record.lame.runs) {
  const tolerance = run.order === 2 ? 0.01 : 0.03;
  assert.ok(relative(run.hoop, lameHoop) < tolerance, "Lamé σθθ");
  assert.ok(relative(run.radial, -LAME.pressure) < tolerance, "Lamé σrr");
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
  const committed = JSON.parse(readFileSync(recordFile, "utf8"));
  const expected = flatten({
    material: committed.material,
    kirsch: committed.kirsch,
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
  recordFile,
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
console.log(`Recorded ${fileURLToPath(recordFile)}.`);
