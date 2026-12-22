// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every published example, built as a user builds it in the GUI
// (lib/pipeline.mjs) and solved on the app's Rust path, against what the C++
// engine's solver computed for the same model (release gate A of v0.7.0,
// KOF-355). The C++ solvers left the engine (KOF-309); what they computed is
// kept in oracle-reference.json, recorded with engine-3397ae8ea1eb:
//
//   all-solid, no constraint tie   Rust AMG CG       vs  MFEM solve_linear_elastic
//   all-shell                      Rust DKT shell    vs  solve_shell
//   topology optimization (solid)  Rust SIMP / level set  vs  optimize_topology
//
// A model with a constraint (MPC) tie had no C++ counterpart: MPC ties exist
// only in the Rust solver (KOF-318), so those cases are checked against their
// closed-form reference by run.mjs alone, and are listed here as such.
//
// A stored result whose example moved on to another model is kept with that
// model in oracle-models.mjs, which nothing publishes. An entry whose model no
// example or kept model builds is kept as `retired`, with
// the reason and the mesh it was computed on: the C++ solvers are gone, so it
// cannot be recomputed, and run.mjs checks the example against its reference.
//
// Run from web/ after `bun run wasm:prepare`:
//
//   bun run validate:oracle                    # every example
//   bun run validate:oracle --example <id>     # one example, e.g. axial-bar
//
// Exits non-zero when a difference is above its tolerance, when an example's
// mesh no longer matches the one the reference was computed on, or when the
// record and the examples no longer match.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ORACLE_EXAMPLES } from "./oracle-models.mjs";
import { ADDED_AFTER_CPP, planOracle } from "./lib/oracle-plan.mjs";
import { buildFromRecipe } from "./lib/pipeline.mjs";
import { routeSolve } from "../../web/src/lib/solve/route.ts";
import { constraintTieCount } from "../../web/src/lib/tie.ts";
import { optimizeSolidInRust } from "../../web/src/lib/solve/topOptRust.ts";
import { loadFem } from "../../web/tests/support/wasm.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REFERENCE = join(here, "oracle-reference.json");
const stored = JSON.parse(readFileSync(REFERENCE, "utf8"));

// Both solvers iterated to a relative residual of 1e-8 (MFEM order 2: 1e-6),
// so their results agree far closer than this; a real difference in the
// assembly or the boundary conditions shows up orders of magnitude above it.
// A topology optimization amplifies round-off over its iterations: the
// compliance after the same number of steps must agree to this.
const { field: FIELD_TOLERANCE, compliance: COMPLIANCE_TOLERANCE } =
  stored.tolerances;

const fem = await loadFem();

const relative = (value, reference) =>
  Math.abs(value - reference) / Math.abs(reference);

const maxNorm = (u) => {
  let largest = 0;
  for (let i = 0; i < u.length; i += 3)
    largest = Math.max(largest, Math.hypot(u[i], u[i + 1], u[i + 2]));
  return largest;
};
const maxOf = (values) => values.reduce((a, b) => Math.max(a, b), 0);

// A stored entry applies to the mesh it was computed on only: a mesher change
// that moves the node or element count makes it stale.
function checkSameMesh(row, was) {
  if (was.nodes !== row.nodes || was.elements !== row.elements)
    throw new Error(
      `${row.id}: the mesh has ${row.nodes} nodes and ${row.elements} elements, the C++ reference was computed on ${was.nodes} and ${was.elements} — the stored comparison no longer applies`,
    );
}

// ── Static examples ──────────────────────────────────────────────────────────

async function staticRow(id, recipe, was) {
  // A reference whose model the example no longer builds, kept with why.
  if (was.retired)
    return { id, path: was.path, oracle: `retired — ${was.retired}` };
  const build = await buildFromRecipe(id, recipe);
  const payload = build.solvePayload;
  const route = routeSolve(payload);
  const row = {
    id,
    nodes: build.nodes.length,
    elements: build.elements.length,
    order:
      payload.kind === "plane"
        ? payload.plane.elementOrder
        : payload.elementOrder,
  };
  checkSameMesh(row, was);
  if (route.path === "solid" && constraintTieCount(payload.tieGroups) > 0)
    return { ...row, path: "Rust AMG CG, MPC tie", oracle: was.oracle };
  if (!was.reference)
    throw new Error(`${REFERENCE} has no C++ reference for "${id}"`);
  const rust = {
    fe: build.fe,
    maxDisplacement: maxNorm(build.result.displacements),
    maxVonMises: maxOf(build.result.vonMises),
  };
  // A stress read-out is taken from the stress at the nodes, which the app
  // settles from each element's corner values by the plot's default, the
  // mean over solid elements and patch recovery over triangles (KOF-532,
  // KOF-428); the record's read-out was taken from the corners' average. That is
  // post-processing, not what the C++ solver computed: such a read-out is
  // compared with its reference by run.mjs, and here the solve is compared on
  // what both solvers return.
  const nodeStress = recipe.readout.probe.kind === "stress";
  const differences = {
    ...(nodeStress ? {} : { fe: relative(rust.fe, was.reference.fe) }),
    maxDisplacement: relative(
      rust.maxDisplacement,
      was.reference.maxDisplacement,
    ),
    maxVonMises: relative(rust.maxVonMises, was.reference.maxVonMises),
  };
  return {
    ...row,
    path: was.path,
    oracle: was.oracle,
    nodeStress,
    differences,
    pass: Object.values(differences).every((d) => d <= FIELD_TOLERANCE),
  };
}

// ── Topology optimization ────────────────────────────────────────────────────

// The Optimize panel's settings for a recipe's study, with `method`.
function topOptSettings(optimize, method) {
  const common = {
    method,
    objective: optimize.objective,
    constraints: { volumeFraction: optimize.volumeFraction },
    filterRadius: method === "simp" ? optimize.filterRadius : "auto",
    maxIterations: optimize.maxIterations,
    tolerance: optimize.tolerance,
    keepLoadsAndSupportsSolid: optimize.keepLoadsAndSupportsSolid,
    // The level-set method has no projection.
    projection: method === "simp" && optimize.projection,
  };
  return method === "simp"
    ? { ...common, penalty: optimize.penalty, moveLimit: optimize.moveLimit }
    : common;
}

async function topOptRows(id, recipe, entries) {
  const build = await buildFromRecipe(id, recipe, { skipOptimization: true });
  const rows = [];
  for (const { method, entry: was } of entries) {
    const settings = topOptSettings(recipe.optimize, method);
    const rust = optimizeSolidInRust(
      fem,
      { ...build.solvePayload, settings },
      () => {},
      () => {},
    );
    const row = {
      id: was.id,
      nodes: build.nodes.length,
      elements: build.elements.length,
      order: 1,
    };
    checkSameMesh(row, was);
    if (!was.reference)
      throw new Error(`${REFERENCE} has no C++ reference for "${row.id}"`);
    // The stored reference is the engine's last step. A run whose design does
    // not come to rest (the MBB beam's SIMP run, KOF-360) meets its tolerance
    // at an iteration that round-off moves, so the two can stop apart: compare
    // the Rust run at the engine's last step when it got there, else end to
    // end.
    const steps = Math.min(rust.history.length, was.reference.iterations);
    const there =
      steps === was.reference.iterations
        ? rust.history[steps - 1]
        : rust.history.at(-1);
    const differences = {
      compliance: relative(there.compliance, was.reference.compliance),
      volume: Math.abs(there.volume - was.reference.volume),
    };
    rows.push({
      ...row,
      path: was.path,
      oracle: was.oracle,
      differences,
      pass:
        differences.compliance <= COMPLIANCE_TOLERANCE &&
        differences.volume <= COMPLIANCE_TOLERANCE,
    });
  }
  return rows;
}

// ── Run ──────────────────────────────────────────────────────────────────────

const { values: flags } = parseArgs({
  options: { example: { type: "string" } },
  strict: true,
});

// The whole record is matched against every example even for one example, so
// a renamed or removed example fails whichever is run.
const plans = planOracle(ORACLE_EXAMPLES, stored.examples);
const selected =
  flags.example === undefined
    ? plans
    : plans.filter((p) => p.id === flags.example);
if (selected.length === 0)
  throw new Error(`no example has the id "${flags.example}"`);

const rows = [];
for (const { id, recipe, entries } of selected) {
  process.stderr.write(`▶ ${id}\n`);
  if (entries === null) rows.push({ id, oracle: ADDED_AFTER_CPP });
  else if (recipe.optimize)
    rows.push(...(await topOptRows(id, recipe, entries)));
  else rows.push(await staticRow(id, recipe, entries[0].entry));
}

const sci = (x) => (x === undefined ? "—" : x.toExponential(1));
const mesh = (r) =>
  r.nodes === undefined
    ? "—"
    : `${r.nodes} nodes, ${r.elements} el., order ${r.order}`;
console.log(
  "| Example | Mesh | Path | C++ reference | Δ probe / Δc | Δ max displacement, max element σvm | Pass |",
);
console.log("|---|---|---|---|---|---|---|");
for (const r of rows) {
  const d = r.differences ?? {};
  const probe = r.nodeStress
    ? "not compared: a node stress (KOF-532)"
    : sci(d.fe ?? d.compliance);
  const solve =
    d.maxDisplacement === undefined
      ? "—"
      : `${sci(d.maxDisplacement)}, ${sci(d.maxVonMises)}`;
  console.log(
    `| ${r.id} | ${mesh(r)} | ${r.path ?? "—"} | ${r.oracle} | ${probe} | ${solve} | ` +
      `${r.pass === undefined ? "n/a" : r.pass ? "pass" : "FAIL"} |`,
  );
}
if (rows.some((r) => r.nodeStress))
  console.log(
    "\nA stress read-out is taken at the nodes, where the app settles its own corner stresses by element type (the mean for solids, patch recovery for triangles; KOF-532, KOF-428) and the stored record averaged the corners; run.mjs checks it against its reference.",
  );

const failed = rows.filter((r) => r.pass === false);
if (failed.length > 0) {
  console.error(
    `${failed.length} example(s) above tolerance: ${failed.map((r) => r.id).join(", ")}`,
  );
  process.exit(1);
}
