// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Topology optimization through the Rust module (crates/kofem-fem/src/topology,
// ADR-0002; the method and its settings are in the Theory Guide,
// /theory/optimization/simp/). SIMP runs on every design domain: all-solid
// models (multigrid CG), pure shells, coupled shell/solid models and 2D plane
// stress and plane strain models (IC(0) CG).
// The reaction–diffusion level-set method runs on all-solid models (method
// "level_set", KOF-358). The optimizer runs one iteration per
// TopologyRun.step(), so the "[topopt] it N: …" progress lines and the live
// density stream (KOF-240) come from here, iteration by iteration. The tests
// compare both methods with stored results
// (web/tests/integration/topopt-rust.test.mjs).
//
// The model reaches Rust through the same helpers as the Rust static solves
// (createRustSolidModel, createShellModel, createMixedModel, createPlaneModel),
// and the settings
// keep the TopOptSettings wire contract and its defaults.

import type { TopOptHistoryEntry, TopOptSettings } from "./contracts.js";
import type {
  ElasticModel,
  LoadCases,
  TopologyRun,
  TopologySettings,
} from "../../wasm/fem/kofem_wasm.js";
import type { TopOptPayload } from "../../workers/solverTypes.js";
import { buildVertexIndexer } from "../solveMeshPacking.js";
import {
  createRustSolidModel,
  describeSolidElements,
  transitionNote,
  rustSolidBoundaryConditions,
} from "./amg.js";
import {
  createMixedModel,
  mixedForces,
  type CoupledEngineArgs,
  type MixedFemModule,
} from "./coupledRust.js";
import {
  createShellModel,
  shellForces,
  type ShellFemModule,
} from "./shellRust.js";
import {
  addPlaneLoads,
  createPlaneModel,
  type PlaneFemModule,
} from "./planeRust.js";
import { release } from "./rustFailure.js";
import { checksLoadPath } from "../topOptConvergence.js";
import {
  topOptLoadCases,
  type CoupledLoadCases,
  type PlaneTopologyInput,
  type ShellTopologyInputs,
} from "./topOptCases.js";

// The classes of the Rust module the optimizer needs, passed in so the worker
// and the node-side tests can each load the module their own way.
export interface TopologyFemModule {
  ElasticModel: typeof ElasticModel;
  TopologySettings: typeof TopologySettings;
  TopologyRun: typeof TopologyRun;
  LoadCases: typeof LoadCases;
}

// The classes the shell and coupled optimizers need.
export interface ShellTopologyFemModule extends ShellFemModule {
  TopologySettings: typeof TopologySettings;
  TopologyRun: typeof TopologyRun;
  LoadCases: typeof LoadCases;
}
export interface CoupledTopologyFemModule extends MixedFemModule {
  TopologySettings: typeof TopologySettings;
  TopologyRun: typeof TopologyRun;
  LoadCases: typeof LoadCases;
}
export interface PlaneTopologyFemModule extends PlaneFemModule {
  TopologySettings: typeof TopologySettings;
  TopologyRun: typeof TopologyRun;
  LoadCases: typeof LoadCases;
}

// The shell SIMP solves stop at ‖f − K·u‖/‖f‖ ≤ 1e-5: as void regions form, a
// thin-wall system's conditioning worsens until a tighter target runs the CG
// budget out mid-run (KOF-245); the sensitivities stay accurate to about this.
const SHELL_CG_TOLERANCE = 1e-5;
// The 2D solves stop at 1e-8: a 2D system is far better conditioned than a
// thin wall's, and the sensitivities, quadratic in u, are then exact to well
// below the optimizer's tolerance.
const PLANE_CG_TOLERANCE = 1e-8;

// The defaults for the optional settings, ADR-0002's choices: the SIMP penalty
// p = 3 and move limit 0.2 of Sigmund's 99-line code (Struct. Multidisc. Optim.
// 21, 2001, https://www.topopt.mek.dtu.dk/apps-and-software), and P = 8
// (P-norm) or 40 (KS) for the stress aggregate
// (/theory/optimization/constraints-and-convergence/).
const DEFAULT_PENALTY = 3;
const DEFAULT_MOVE_LIMIT = 0.2;
const DEFAULT_STREAM_EVERY = 1;
const DEFAULT_PNORM_P = 8;
const DEFAULT_KS_P = 40;
// A stress limit needs ρ > 0: the qp-relaxed stress ρ^(p−q)·σ has an
// unbounded derivative at ρ = 0 (Le et al. 2010 use 1e-3).
const STRESS_RHO_MIN = 1e-3;

const present = <T>(value: T | null | undefined): value is T =>
  value !== undefined && value !== null;

// %g with `digits` significant digits, the number format of the log lines
// (parseTopOptLogLine reads them back).
function general(value: number, digits: number): string {
  return String(Number(value.toPrecision(digits)));
}

function requirePositiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0)
    throw new Error(`${name} must be a positive integer`);
  return value;
}

// The optimization method; SIMP is the default.
function methodOf(settings: TopOptSettings): "simp" | "level_set" {
  const { method } = settings;
  if (method === undefined || method === "simp") return "simp";
  if (method === "level_set") return method;
  throw new Error(
    `unknown topology-optimization method "${String(method)}" — expected "simp" or "level_set"`,
  );
}

// The objective's bound, refusing an unknown objective and a missing bound.
// Shared by both methods, so every run is refused in one order: objective,
// bound, then method rules.
function objectiveBound(settings: TopOptSettings): number | undefined {
  const { objective, constraints } = settings;
  if (objective !== "min_compliance" && objective !== "min_volume")
    throw new Error(
      `unknown topology-optimization objective "${String(objective)}" — expected "min_compliance" or "min_volume"`,
    );
  const minVolume = objective === "min_volume";
  const bound = minVolume
    ? constraints.complianceLimit
    : constraints.volumeFraction;
  if (!present(bound) && !(minVolume && present(constraints.maxStress)))
    throw new Error(
      minVolume
        ? "the min_volume objective requires constraints.complianceLimit (the compliance ceiling c_allow, > 0), constraints.maxStress (the von Mises limit sigma_allow, > 0), or both"
        : "the min_compliance objective requires constraints.volumeFraction (the target material fraction, in (0, 1])",
    );
  return present(bound) ? bound : undefined;
}

// What a run returns: the element densities, and for the level-set method
// φ per vertex in store node order (buildVertexIndexer), which the viewport
// contours at φ = 0. `converged` is false when the run stopped at its
// iteration limit (KOF-412): its design is not an optimum. `iterations` is
// how many it ran; a capped run that fell back to an earlier feasible design
// ran more than its history keeps. `lengthScale` is the filter radius (SIMP)
// or ℓ (level set) the run used, in model length units: the one the mesh set
// when the settings left it "auto" (KOF-629). `fullCompliance` is the
// compliance of the full part, the reference for a minimum-volume limit.
// `loadPathBroken` says the returned design no longer joins the load to the
// supports: on a level-set run, and on a converged SIMP run with the
// projection (KOF-249), whose crisp design the check can read.
export interface TopOptRunResult {
  density: Float64Array;
  levelSet?: Float64Array;
  history: TopOptHistoryEntry[];
  converged: boolean;
  iterations: number;
  lengthScale: number;
  fullCompliance: number;
  loadPathBroken?: boolean;
}

// What a streamed design carries besides its densities: what Results, the
// report and the analysis file show for it, so a cancelled run can keep its
// last design (KOF-629). The history up to the streamed iteration arrives in
// pieces, each design sending only what the receiver lacks: it keeps the
// first `historyFrom` entries it holds and appends `history`, so a long run
// streams each entry once. `levelSet` is φ per vertex and `loadPathBroken`
// whether the design still joins load and supports, where the run has
// checked it: on level-set runs, and on a converged crisp SIMP run (KOF-249).
export interface StreamedDesign {
  historyFrom: number;
  history: TopOptHistoryEntry[];
  levelSet?: Float64Array;
  loadPathBroken?: boolean;
  lengthScale: number;
}

// One streamed iteration as the worker posts it.
export interface StreamedIteration extends StreamedDesign {
  it: number;
  density: Float64Array;
}

export type OnDensity = (
  iteration: number,
  density: Float64Array,
  design: StreamedDesign,
) => void;

// The level-set run's arguments from the wire settings: the method takes
// minimum compliance only, without a stress limit.
function levelSetArguments(settings: TopOptSettings): {
  volumeFraction: number;
  maxIterations: number;
  streamEvery: number;
  passiveSolid: Uint32Array;
  passiveVoid: Uint32Array;
  keepLoadsAndSupportsSolid: boolean;
} {
  const keepLoadsAndSupportsSolid = keepsLoadsAndSupportsSolid(settings);
  if (projects(settings))
    throw new Error(
      "the level-set method has no density projection: its boundary is sharp already — turn the projection off, or use SIMP",
    );
  const bound = objectiveBound(settings);
  if (present(settings.constraints.maxStress) || present(settings.stress))
    throw new Error(
      "the level-set method does not support the maximum-stress constraint (constraints.maxStress) — remove the stress limit, or use SIMP for a stress-constrained run",
    );
  if (settings.objective !== "min_compliance" || bound === undefined)
    throw new Error(
      "the level-set method supports the min_compliance objective only — switch the objective to minimum compliance, or use SIMP for min_volume",
    );
  const { passive } = settings;
  return {
    volumeFraction: bound,
    maxIterations: requirePositiveInteger(
      settings.maxIterations,
      "maxIterations",
    ),
    streamEvery: streamEveryOf(settings),
    passiveSolid: Uint32Array.from(passive?.solid ?? []),
    passiveVoid: Uint32Array.from(passive?.void ?? []),
    keepLoadsAndSupportsSolid,
  };
}

function streamEveryOf(settings: TopOptSettings): number {
  return requirePositiveInteger(
    // eslint-disable-next-line kofem/no-silent-fallback -- streamEvery is optional in TopOptSettings; the documented default streams every iteration
    settings.streamEvery ?? DEFAULT_STREAM_EVERY,
    "streamEvery",
  );
}

// The second header line of a level-set run.
function describeLevelSetUpdate(run: TopologyRun): string {
  const update = run.levelSetUpdate;
  if (update === undefined)
    throw new Error("The run is not a level-set optimization.");
  const [timeStep, volumeStep, eminRel] = update;
  const ell = run.filterRadius;
  return (
    `[topopt] level set: l=${general(ell, 4)} (tau=${general(ell * ell, 4)}), ` +
    `dt=${general(timeStep, 3)}, volume step=${general(volumeStep, 3)}, ` +
    `E_min/E0=${eminRel.toExponential(1)}`
  );
}

// The filter radius (SIMP) or regularization length (level set) as the Rust run
// takes it: undefined asks for its size from the mesh.
function lengthScale(settings: TopOptSettings): number | undefined {
  return settings.filterRadius === "auto" ? undefined : settings.filterRadius;
}

// Where a run keeps its elements solid when the settings ask it to
// (KOF-644): at every node the assembled supports and forces act on, on a
// solid or 2D model, whose loads all act on its boundary; or at the given
// nodes in the model's own numbering, on a shell or coupled model, where a
// pressure on the facets acts on the design itself (lib/solve/keepSolid.ts).
const LOADS_AND_SUPPORTS = "loads_and_supports";
type KeepSolidAt = typeof LOADS_AND_SUPPORTS | Uint32Array;

// Whether the run keeps the elements at its loads and supports solid; a
// caller without the type checker can leave the field out, and that is
// refused rather than read as off.
function keepsLoadsAndSupportsSolid(settings: TopOptSettings): boolean {
  const keep: unknown = settings.keepLoadsAndSupportsSolid;
  if (typeof keep !== "boolean")
    throw new Error("keepLoadsAndSupportsSolid must be true or false");
  return keep;
}

// The run header's mention of the elements kept solid.
function keepSolidNote(keep: boolean): string {
  return keep ? ", solid at loads and supports" : "";
}

// Whether a SIMP run projects its densities (KOF-249); refused when left out,
// as keepsLoadsAndSupportsSolid.
function projects(settings: TopOptSettings): boolean {
  const projection: unknown = settings.projection;
  if (typeof projection !== "boolean")
    throw new Error("projection must be true or false");
  return projection;
}

// The run header's mention of the Heaviside projection (KOF-249), with the
// β range the Rust settings hold.
function projectionNote(rust: TopologySettings, projection: boolean): string {
  if (!projection) return "";
  const start = rust.projectionBetaStart;
  const max = rust.projectionBetaMax;
  if (start === undefined || max === undefined)
    throw new Error("the projected run's settings hold no β range");
  return `, projection beta ${start} to ${max}`;
}

// Translate the wire settings into the Rust settings, refusing missing or
// contradictory fields. Returns the settings and the run header to log.
function buildSettings(
  fem: { TopologySettings: typeof TopologySettings },
  settings: TopOptSettings,
  keepSolidAt: KeepSolidAt,
): {
  rust: TopologySettings;
  header: string;
  penalty: number;
  moveLimit: number;
} {
  const { objective, constraints } = settings;
  const keep = keepsLoadsAndSupportsSolid(settings);
  const projection = projects(settings);
  const bound = objectiveBound(settings);
  if (methodOf(settings) !== "simp")
    throw new Error(
      "The level-set method runs on solid models only: use SIMP for shell, coupled and 2D models.",
    );
  const minVolume = objective === "min_volume";
  const { maxStress } = constraints;
  if (!present(maxStress) && present(settings.stress))
    throw new Error(
      "the stress block (aggregation settings) needs constraints.maxStress — there is no stress limit to tune",
    );

  // eslint-disable-next-line kofem/no-silent-fallback -- penalty is optional in TopOptSettings; the documented default is p = 3
  const penalty = settings.penalty ?? DEFAULT_PENALTY;
  // eslint-disable-next-line kofem/no-silent-fallback -- moveLimit is optional in TopOptSettings; the documented default is 0.2
  const moveLimit = settings.moveLimit ?? DEFAULT_MOVE_LIMIT;
  const maxIterations = requirePositiveInteger(
    settings.maxIterations,
    "maxIterations",
  );
  const streamEvery = streamEveryOf(settings);
  const rust = new fem.TopologySettings(
    objective,
    minVolume ? undefined : bound,
    minVolume ? bound : undefined,
    penalty,
    lengthScale(settings),
    moveLimit,
    maxIterations,
    settings.tolerance,
    present(maxStress) ? STRESS_RHO_MIN : 0,
    streamEvery,
  );
  try {
    let stressNote = "";
    if (present(maxStress)) {
      if (!Number.isFinite(maxStress) || maxStress <= 0)
        throw new Error("constraints.maxStress must be a finite stress > 0");
      const block = settings.stress;
      // eslint-disable-next-line kofem/no-silent-fallback -- the stress block and its fields are optional in TopOptSettings; the documented aggregation is the P-norm
      const aggregation = block?.aggregation ?? "pnorm";
      const parameter =
        block?.p ?? (aggregation === "ks" ? DEFAULT_KS_P : DEFAULT_PNORM_P);
      const relaxation = block?.q ?? penalty - 0.5;
      rust.setStressLimit(maxStress, aggregation, parameter, relaxation);
      stressNote = ` + max_stress sigma_allow=${general(maxStress, 6)} (${aggregation} P=${general(parameter, 3)}, q=${general(relaxation, 3)})`;
    }
    if (present(settings.passive))
      rust.setPassive(
        Uint32Array.from(settings.passive.solid ?? []),
        Uint32Array.from(settings.passive.void ?? []),
      );
    if (keep) {
      if (keepSolidAt === LOADS_AND_SUPPORTS)
        rust.setKeepSolidAtLoadsAndSupports();
      else rust.setKeepSolidAtNodes(keepSolidAt);
    }
    if (projection) rust.setHeavisideProjection();
    // Without a bound only a stress-limited min_volume run gets this far.
    const formulation = !present(bound)
      ? "min_volume"
      : minVolume
        ? `min_volume c_allow=${general(bound, 6)}`
        : `min_compliance volfrac=${bound.toFixed(3)}`;
    return {
      rust,
      header: `${formulation}${stressNote}${keepSolidNote(keep)}${projectionNote(rust, projection)}`,
      penalty,
      moveLimit,
    };
  } catch (error) {
    release(rust);
    throw error;
  }
}

// The progress line of one iteration (parseTopOptLogLine reads it).
function iterationLine(entry: TopOptHistoryEntry): string {
  const line = `[topopt] it ${entry.it}: c=${general(entry.compliance, 6)} vol=${entry.volume.toFixed(4)} change=${general(entry.max_change, 4)}`;
  const stressed =
    entry.stress === undefined || entry.max_stress === undefined
      ? line
      : `${line} sigma=${general(entry.stress, 6)} sigma_max=${general(entry.max_stress, 6)}`;
  return entry.beta === undefined
    ? stressed
    : `${stressed} beta=${general(entry.beta, 3)}`;
}

// What is done with a run once it is built, before it is freed: step it to
// its end (finishOptimization), or measure the full part.
export type FinishRun<R> = (run: TopologyRun) => R;

// Step the run to its end: the optimization. `onDensity` receives the design
// every `streamEvery` iterations and always on the last, whose field is the
// returned density.
export function finishOptimization(
  settings: TopOptSettings,
  log: (line: string) => void,
  onDensity: OnDensity,
): FinishRun<TopOptRunResult> {
  return (run) => runToCompletion(run, settings, log, onDensity);
}

// What the check of a saved design finds: what its own run would have
// reported (TopOptRunResult).
export interface LoadPathCheck {
  loadPathBroken: boolean;
  lengthScale: number;
}

// Check a design an earlier run returned, on a run built from the same model
// and settings, without a step (KOF-671).
export function checkLoadPath(density: Float64Array): FinishRun<LoadPathCheck> {
  return (run) => ({
    loadPathBroken: run.breaksLoadPath(density),
    lengthScale: run.filterRadius,
  });
}

// Optimize an all-solid model of linear tetrahedra and hexahedra (one design
// density per element, tets first, then hexes) in Rust, with SIMP or, for
// method "level_set", the level-set method, which also returns φ per store
// node. Ties are not applied to the design domain (routeTopOpt refuses them).
// Throws on an ill-posed problem.
export function optimizeSolidInRust(
  fem: TopologyFemModule,
  payload: TopOptPayload,
  log: (line: string) => void,
  onDensity: OnDensity,
): TopOptRunResult {
  return solidTopologyRun(
    fem,
    payload,
    log,
    finishOptimization(payload.settings, log, onDensity),
  );
}

// Build the run of an all-solid model, log its header and `finish` it.
export function solidTopologyRun<R>(
  fem: TopologyFemModule,
  payload: TopOptPayload,
  log: (line: string) => void,
  finish: FinishRun<R>,
): R {
  const { settings } = payload;
  const levelSet = methodOf(settings) === "level_set";
  // Refuse the settings before the model is built: a bad setting costs no
  // assembly.
  const levelSetArgs = levelSet ? levelSetArguments(settings) : null;
  if (payload.elements.some((e) => e.type !== "CTETRA" && e.type !== "CHEXA"))
    throw new Error(
      "The Rust optimizer takes solid models of tetrahedra and hexahedra only.",
    );
  const vid = buildVertexIndexer(payload.nodes);
  const { elastic, tetCount, hexCount } = createRustSolidModel(
    fem,
    payload,
    1,
    vid,
  );
  try {
    const transitions = transitionNote(elastic);
    if (transitions !== null) log(`[topopt] ${transitions}`);
    // The supports are the same in every case.
    const [first, ...rest] = topOptLoadCases(payload).map(
      ({ weight, loads, surfaceLoads }) => ({
        weight,
        ...rustSolidBoundaryConditions(
          elastic,
          { constraints: payload.constraints, loads, surfaceLoads },
          vid,
        ),
      }),
    );
    if (first === undefined) throw new Error("topOptLoadCases gave no case");
    const { fixedDofs, fixedValues } = first;
    const loadCases = [first, ...rest];
    if (levelSetArgs !== null) {
      const run = withLoadCases(fem, loadCases, (cases) =>
        fem.TopologyRun.levelSetMethod(
          elastic,
          fixedDofs,
          fixedValues,
          cases,
          levelSetArgs.volumeFraction,
          lengthScale(settings),
          levelSetArgs.maxIterations,
          settings.tolerance,
          levelSetArgs.streamEvery,
          levelSetArgs.passiveSolid,
          levelSetArgs.passiveVoid,
          levelSetArgs.keepLoadsAndSupportsSolid,
        ),
      );
      try {
        log(
          `[topopt] level_set min_compliance volfrac=${levelSetArgs.volumeFraction.toFixed(3)}${keepSolidNote(levelSetArgs.keepLoadsAndSupportsSolid)}: ` +
            `${describeSolidElements(tetCount, hexCount)}, ${run.dofCount} dofs, ` +
            `l=${general(run.filterRadius, 4)}, maxit=${levelSetArgs.maxIterations}, ` +
            `tol=${general(settings.tolerance, 4)} — solving with Rust multigrid CG`,
        );
        log(describeLevelSetUpdate(run));
        return finish(run);
      } finally {
        release(run);
      }
    }
    return runRust(
      fem,
      settings,
      LOADS_AND_SUPPORTS,
      (rust) =>
        withLoadCases(
          fem,
          loadCases,
          (cases) =>
            new fem.TopologyRun(elastic, fixedDofs, fixedValues, cases, rust),
        ),
      (run, header, penalty, moveLimit) =>
        `[topopt] ${header}: ${describeSolidElements(tetCount, hexCount)}, ${run.dofCount} dofs, ` +
        `${describeLoop(run, settings, penalty, moveLimit)} — solving with Rust multigrid CG`,
      log,
      finish,
    );
  } finally {
    release(elastic);
  }
}

// Hand the load cases to `start` as Rust holds them, and free them after.
function withLoadCases(
  fem: { LoadCases: typeof LoadCases },
  loadCases: readonly { weight: number; forces: Float64Array }[],
  start: (cases: LoadCases) => TopologyRun,
): TopologyRun {
  const cases = new fem.LoadCases();
  try {
    for (const { weight, forces } of loadCases) cases.add(weight, forces);
    return start(cases);
  } finally {
    release(cases);
  }
}

// Build the run with `start`, log its header and `finish` it, freeing the
// Rust settings and run on every path.
function runRust<R>(
  fem: { TopologySettings: typeof TopologySettings },
  settings: TopOptSettings,
  keepSolidAt: KeepSolidAt,
  start: (rust: TopologySettings) => TopologyRun,
  describe: (
    run: TopologyRun,
    header: string,
    penalty: number,
    moveLimit: number,
  ) => string,
  log: (line: string) => void,
  finish: FinishRun<R>,
): R {
  const { rust, header, penalty, moveLimit } = buildSettings(
    fem,
    settings,
    keepSolidAt,
  );
  let run: TopologyRun;
  try {
    run = start(rust);
  } finally {
    release(rust);
  }
  try {
    log(describe(run, header, penalty, moveLimit));
    return finish(run);
  } finally {
    release(run);
  }
}

// The run header's tail: penalty, filter, move limit, cap and tolerance.
function describeLoop(
  run: TopologyRun,
  settings: TopOptSettings,
  penalty: number,
  moveLimit: number,
): string {
  return (
    `p=${penalty.toFixed(2)}, r_min=${general(run.filterRadius, 4)}, ` +
    `move=${moveLimit.toFixed(3)}, maxit=${settings.maxIterations}, ` +
    `tol=${general(settings.tolerance, 4)}`
  );
}

// Optimize the facets of a pure-shell model (one design density per facet) with
// SIMP in Rust. Takes the shell solve's payload (buildShellEngineInputs).
// Several shell materials keep their stiffness ratios. `keepSolidAt` are the
// vertices whose facets the run keeps solid when the settings ask it to
// (keepSolidAtVertices). Throws on an ill-posed problem.
export function optimizeShellInRust(
  fem: ShellTopologyFemModule,
  inputs: ShellTopologyInputs,
  settings: TopOptSettings,
  log: (line: string) => void,
  onDensity: OnDensity,
  keepSolidAt: Uint32Array,
): TopOptRunResult {
  return shellTopologyRun(
    fem,
    inputs,
    settings,
    log,
    keepSolidAt,
    finishOptimization(settings, log, onDensity),
  );
}

// Build the run of a pure-shell model, log its header and `finish` it.
export function shellTopologyRun<R>(
  fem: ShellTopologyFemModule,
  inputs: ShellTopologyInputs,
  settings: TopOptSettings,
  log: (line: string) => void,
  keepSolidAt: Uint32Array,
  finish: FinishRun<R>,
): R {
  const { model, bcs, nodeCount, triangleCount } = createShellModel(
    fem,
    inputs,
  );
  try {
    const loadCases =
      inputs.loadCases === undefined
        ? [{ weight: 1, forces: shellForces(model, inputs.bcsJson) }]
        : inputs.loadCases.map(({ weight, bcsJson }) => ({
            weight,
            forces: shellForces(model, bcsJson),
          }));
    return runRust(
      fem,
      settings,
      keepSolidAt,
      (rust) =>
        withLoadCases(fem, loadCases, (cases) =>
          fem.TopologyRun.shell(
            model,
            Uint32Array.from(bcs.fixedDofs),
            Float64Array.from(bcs.fixedValues),
            cases,
            rust,
            SHELL_CG_TOLERANCE,
          ),
        ),
      (run, header, penalty, moveLimit) =>
        `[topopt] shell ${header}: ${triangleCount} facets, ${nodeCount} nodes, ` +
        `${run.dofCount} dofs, ${describeLoop(run, settings, penalty, moveLimit)} — ` +
        "solving with Rust IC(0) CG",
      log,
      finish,
    );
  } finally {
    release(model);
  }
}

// Optimize a coupled model — tets and shell facets over one node pool, joined
// by couplings that are not design variables — with SIMP in Rust (one density
// per element, tets first, then facets). Takes the coupled solve's arguments
// (buildCoupledEngineInputs). `keepSolidAt` are the pool nodes whose elements
// the run keeps solid when the settings ask it to (keepSolidAtPool). Throws on
// an ill-posed problem.
export function optimizeCoupledInRust(
  fem: CoupledTopologyFemModule,
  args: CoupledEngineArgs & CoupledLoadCases,
  settings: TopOptSettings,
  log: (line: string) => void,
  onDensity: OnDensity,
  keepSolidAt: Uint32Array,
): TopOptRunResult {
  return coupledTopologyRun(
    fem,
    args,
    settings,
    log,
    keepSolidAt,
    finishOptimization(settings, log, onDensity),
  );
}

// Build the run of a coupled model, log its header and `finish` it.
export function coupledTopologyRun<R>(
  fem: CoupledTopologyFemModule,
  args: CoupledEngineArgs & CoupledLoadCases,
  settings: TopOptSettings,
  log: (line: string) => void,
  keepSolidAt: Uint32Array,
  finish: FinishRun<R>,
): R {
  const { model, couplings, fixedDofs, fixedValues } = createMixedModel(
    fem,
    args,
  );
  try {
    const loadCases =
      args.loadCases === undefined
        ? [{ weight: 1, forces: mixedForces(model, args) }]
        : args.loadCases.map(({ weight, loads }) => ({
            weight,
            forces: mixedForces(model, loads),
          }));
    return runRust(
      fem,
      settings,
      keepSolidAt,
      (rust) =>
        withLoadCases(fem, loadCases, (cases) =>
          fem.TopologyRun.coupled(
            model,
            couplings,
            fixedDofs,
            fixedValues,
            cases,
            rust,
            SHELL_CG_TOLERANCE,
            "incomplete-cholesky",
          ),
        ),
      (run, header, penalty, moveLimit) =>
        `[topopt] coupled ${header}: ${args.mesh.tets.length / 4} tets + ` +
        `${args.mesh.triangles.length / 3} facets, ${model.vertexCount} nodes, ` +
        `${args.coupling.ref.length} couplings, ${run.dofCount} dofs, ` +
        `${describeLoop(run, settings, penalty, moveLimit)} — solving with Rust IC(0) CG`,
      log,
      finish,
    );
  } finally {
    release(couplings);
    release(model);
  }
}

// Optimize the triangles of a 2D model (one design density per triangle, in
// the order of the input's triangles) with SIMP in Rust. Takes the plane
// solve's input (planeTopologyInput), so the design sees exactly the supports
// and loads the solve applies. Throws on an ill-posed problem.
export function optimizePlaneInRust(
  fem: PlaneTopologyFemModule,
  input: PlaneTopologyInput,
  settings: TopOptSettings,
  log: (line: string) => void,
  onDensity: OnDensity,
): TopOptRunResult {
  return planeTopologyRun(
    fem,
    input,
    settings,
    log,
    finishOptimization(settings, log, onDensity),
  );
}

// Build the run of a 2D model, log its header and `finish` it.
export function planeTopologyRun<R>(
  fem: PlaneTopologyFemModule,
  input: PlaneTopologyInput,
  settings: TopOptSettings,
  log: (line: string) => void,
  finish: FinishRun<R>,
): R {
  const model = createPlaneModel(fem, input);
  try {
    // createPlaneModel gave the model the first case's loads.
    const [first, ...rest] = input.loadCases ?? [];
    if (first !== undefined) model.closeLoadCase(first.weight);
    for (const loadCase of rest) {
      addPlaneLoads(model, loadCase);
      model.closeLoadCase(loadCase.weight);
    }
    return runRust(
      fem,
      settings,
      LOADS_AND_SUPPORTS,
      (rust) => fem.TopologyRun.plane(model, rust, PLANE_CG_TOLERANCE),
      (run, header, penalty, moveLimit) =>
        `[topopt] 2d ${input.idealisation.replace("_", " ")} ${header}: ` +
        `${model.triangleCount} triangles of order ${input.elementOrder}, ` +
        `t = ${input.thickness} mm, ${run.dofCount} dofs, ` +
        `${describeLoop(run, settings, penalty, moveLimit)} — solving with Rust IC(0) CG`,
      log,
      finish,
    );
  } finally {
    release(model);
  }
}

// Step `run` until it finishes, logging every iteration and streaming the
// design when the run asks to.
function runToCompletion(
  run: TopologyRun,
  settings: TopOptSettings,
  log: (line: string) => void,
  onDensity: OnDensity,
): TopOptRunResult {
  const history: TopOptHistoryEntry[] = [];
  // How much of the history the last streamed design brought the receiver.
  let historyStreamed = 0;
  let converged = false;
  let iterations = 0;
  for (;;) {
    const step = run.step();
    try {
      const stress = step.stress;
      const maxStress = step.maxStress;
      const beta = step.beta;
      const entry: TopOptHistoryEntry = {
        it: step.iteration,
        objective:
          settings.objective === "min_volume" ? step.volume : step.compliance,
        compliance: step.compliance,
        volume: step.volume,
        max_change: step.maxChange,
        ...(stress === undefined ? {} : { stress }),
        ...(maxStress === undefined ? {} : { max_stress: maxStress }),
        ...(beta === undefined ? {} : { beta }),
      };
      history.push(entry);
      log(iterationLine(entry));
      const note = step.note;
      if (note !== undefined) log(`[topopt] ${note}`);
      if (step.stream) {
        // A capped run that falls back streams an earlier design than the
        // last one, whose history ends before what was already sent.
        const historyFrom = Math.min(historyStreamed, step.densityIteration);
        const levelSet = run.levelSet;
        const loadPathBroken = run.loadPathBroken;
        onDensity(step.densityIteration, run.density, {
          historyFrom,
          history: history.slice(historyFrom, step.densityIteration),
          ...(levelSet === undefined ? {} : { levelSet }),
          ...(loadPathBroken === undefined ? {} : { loadPathBroken }),
          lengthScale: run.filterRadius,
        });
        historyStreamed = step.densityIteration;
      }
      if (step.finished) {
        converged = step.converged;
        iterations = step.iteration;
        break;
      }
    } finally {
      release(step);
    }
  }
  // A capped run that fell back to its last feasible design drops the steps
  // after it, so the history ends on the design it returns.
  history.length = run.historyLength;
  const density = run.density;
  const levelSet = run.levelSet;
  const returning =
    levelSet === undefined
      ? `${density.length} densities`
      : `${density.length} densities and ${levelSet.length} level-set values`;
  log(
    `[topopt] complete: ${history.length} iteration(s), ${converged ? "converged" : "hit max_iterations"}; returning ${returning}`,
  );
  const lengthScale = run.filterRadius;
  // One more solve on a minimum-compliance SIMP run; the others started from
  // the full part.
  const fullCompliance = run.fullCompliance();
  const loadPathBroken = run.loadPathBroken;
  const checked = checksLoadPath({
    levelSet: levelSet !== undefined,
    projection: settings.projection,
    converged,
  });
  if (checked && loadPathBroken === undefined)
    throw new Error("The run did not say whether its design carries the load.");
  if (loadPathBroken === true)
    log(
      levelSet === undefined
        ? "[topopt] the design no longer joins the load to the supports: a load has no material joined to a support through whole element faces"
        : "[topopt] the design no longer joins the load to the supports: the void carries most of the load",
    );
  if (levelSet === undefined)
    return {
      density,
      history,
      converged,
      iterations,
      lengthScale,
      fullCompliance,
      ...(checked ? { loadPathBroken } : {}),
    };
  return {
    density,
    levelSet,
    history,
    converged,
    iterations,
    lengthScale,
    fullCompliance,
    loadPathBroken,
  };
}
