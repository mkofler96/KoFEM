// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D plane stress / plane strain solve through the Rust module's
// PlaneModel. The `kofem_fem::plane` module docs define the model.

import type { PlaneModel, PlaneSettings } from "../../wasm/fem/kofem_wasm.js";
import type { PlaneEdgeMidpoint } from "../../store/geometrySlice.js";
import type { ContinuationPrompt } from "./cgRun.js";
import {
  convergedLine,
  loadsNote,
  oneCase,
  onlyResult,
  solveOnSharedSystem,
  type SolveCases,
} from "./loadCaseRun.js";
import { parseReactions, type ReactionSummary } from "./reactions.js";
import { release } from "./rustFailure.js";

type Vec3 = [number, number, number];

export type PlaneIdealisation = "plane_stress" | "plane_strain";

export interface PlaneFrameInput {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
}

// Holds the nodes of the group's edges at the given ux, uy; an absent
// component stays free.
export interface PlaneSupport {
  group: number;
  ux?: number;
  uy?: number;
}

// A total force in N spread by edge length, or a pressure in N/mm² that is
// positive pushing into the part.
export type PlaneLoad =
  | { group: number; kind: "force"; force: [number, number] }
  | { group: number; kind: "pressure"; pressure: number };

// Loads, supports and results are in the frame's (u, v) axes.
export interface PlaneSolveInput {
  idealisation: PlaneIdealisation;
  // mm: the plate thickness, or the depth under plane strain.
  thickness: number;
  elementOrder: 1 | 2;
  frame: PlaneFrameInput;
  mesh: {
    // x, y, z per vertex, on the frame's plane.
    vertices: readonly number[];
    triangles: readonly number[];
    // Where a quadratic triangle puts the midpoint of an edge on a curved
    // CAD edge: on the curve (KOF-635). Other edges take their chord's middle.
    edgeMidpoints: readonly PlaneEdgeMidpoint[];
    materialOfTriangle: readonly number[];
  };
  materials: readonly { young_modulus: number; poisson_ratio: number }[];
  // Boundary edges as vertex pairs.
  edgeGroups: readonly { edges: readonly (readonly [number, number])[] }[];
  supports: readonly PlaneSupport[];
  loads: readonly PlaneLoad[];
}

// The Rust module's layout of a stress state: σxx, σyy, τxy, σzz, εzz, von
// Mises, then the principal stresses σ1 ≥ σ2 ≥ σ3.
export const PLANE_STRESS_STRIDE = 9;
const VON_MISES = 5;

// Per node: the vertices, then (order 2) the edge midpoints.
export interface PlaneSolveResult {
  // ux, uy per node.
  displacements: Float64Array;
  // x, y, z per node.
  translations: Float64Array;
  nodeCoordinates: Float64Array;
  centreStress: Float64Array;
  // Three corners per triangle.
  cornerStress: Float64Array;
  // In x, y, z per triangle corner, as the solid path lays them out.
  stressTensors: Float64Array;
  vonMises: Float64Array;
  // In x, y, z, totals over the thickness, one support per entry of the
  // input's supports, in order.
  reactions: ReactionSummary;
  iterations: number;
}

// The Rust module's classes the 2D solve needs, passed in so the worker and
// the node-side tests can each load the module their own way.
export interface PlaneFemModule {
  PlaneModel: typeof PlaneModel;
  PlaneSettings: typeof PlaneSettings;
}

// Stop on the force residual ‖f − K·u‖ / ‖f‖ below 1e-10, the tolerance of the
// shell and mixed solves (shellRust.ts, coupledRust.ts).
const RELATIVE_TOLERANCE = 1e-10;
const LOG_EVERY = 100;

// κ(K) grows as 1/h² ∝ n on a 2D mesh, so IC(0)-preconditioned CG needs
// O(√n) iterations: measured 2.7·√n (linear) and 4.2·√n (quadratic) on a
// cantilever strip from 600 to 300k unknowns. 20·√n leaves room for
// distorted meshes and stiffness contrasts; the user is asked before more.
function defaultIterationLimit(dofCount: number): number {
  return Math.max(1000, Math.ceil(20 * Math.sqrt(dofCount)));
}

// The model with its edge groups, supports and loads; the caller frees it.
// The solve and the topology optimizer (topOptRust.ts) build it alike.
export function createPlaneModel(
  fem: PlaneFemModule,
  input: PlaneSolveInput,
): PlaneModel {
  const { frame, mesh } = input;
  const settings = new fem.PlaneSettings(
    input.idealisation,
    input.thickness,
    input.elementOrder,
  );
  let model: PlaneModel;
  try {
    model = new fem.PlaneModel(
      Float64Array.from(mesh.vertices),
      Uint32Array.from(mesh.triangles),
      Uint32Array.from(mesh.edgeMidpoints.flatMap(({ a, b }) => [a, b])),
      Float64Array.from(mesh.edgeMidpoints.flatMap(({ point }) => point)),
      Uint32Array.from(mesh.materialOfTriangle),
      Float64Array.from(
        input.materials.flatMap((m) => [m.young_modulus, m.poisson_ratio]),
      ),
      Float64Array.from([
        ...frame.origin,
        ...frame.u,
        ...frame.v,
        ...frame.normal,
      ]),
      settings,
    );
  } finally {
    release(settings);
  }
  try {
    addPlaneLoads(model, input);
    for (const support of input.supports)
      model.addSupport(support.group, support.ux, support.uy);
  } catch (err) {
    release(model);
    throw err;
  }
  return model;
}

// Add a load case's edge groups and the loads on them. The model numbers its
// groups on, so the loads of a further case keep to their own.
export function addPlaneLoads(
  model: PlaneModel,
  { edgeGroups, loads }: PlaneLoads,
): void {
  const groups = edgeGroups.map((group) =>
    model.addEdgeGroup(Uint32Array.from(group.edges.flat())),
  );
  for (const load of loads) {
    const group = groups[load.group];
    if (group === undefined)
      throw new Error(
        `2D model: a load on edge group ${load.group} of ${groups.length}`,
      );
    addLoad(model, { ...load, group });
  }
}

function addLoad(model: PlaneModel, load: PlaneLoad): void {
  switch (load.kind) {
    case "force":
      model.addForce(load.group, load.force[0], load.force[1]);
      return;
    case "pressure":
      model.addPressure(load.group, load.pressure);
      return;
    default: {
      const unhandled: never = load;
      throw new Error(`2D model: unknown load ${JSON.stringify(unhandled)}`);
    }
  }
}

// The refusal the solve would make for this model's mesh, loads and
// supports, or null: for the Solve panel's check before solving.
export function checkPlaneLoadCase(
  fem: PlaneFemModule,
  input: PlaneSolveInput,
): string | null {
  let model: PlaneModel | null = null;
  try {
    model = createPlaneModel(fem, input);
    model.checkLoadCase(0);
    return null;
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return err.message;
  } finally {
    if (model !== null) release(model);
  }
}

export async function solvePlaneInRust(
  fem: PlaneFemModule,
  input: PlaneSolveInput,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
): Promise<PlaneSolveResult> {
  return onlyResult(
    await solvePlaneCasesInRust(
      fem,
      input,
      oneCase(input),
      iterationLimit,
      askToContinue,
      log,
    ),
  );
}

export type PlaneLoads = Pick<PlaneSolveInput, "edgeGroups" | "loads">;

// The solve under every load case; `input` holds the first one's loads.
export async function solvePlaneCasesInRust(
  fem: PlaneFemModule,
  input: PlaneSolveInput,
  cases: SolveCases<PlaneLoads>,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
): Promise<PlaneSolveResult[]> {
  const model = createPlaneModel(fem, input);
  try {
    if (cases.count > 1) await addPlaneCases(model, cases);
    const started = performance.now();
    const nonzeros = model.assemble();
    log(
      `[2d] Rust ${input.idealisation.replace("_", " ")} solve: ${model.nodeCount} nodes, ` +
        `${model.triangleCount} triangles of order ${input.elementOrder}, t = ${input.thickness} mm; ` +
        `${input.supports.length} supports, ${loadsNote(cases, input.loads.length)}; ` +
        `${nonzeros} stiffness entries assembled`,
    );
    return await solveOnSharedSystem({
      cases: { ...cases, loads: (index) => index },
      forces: (index) => model.loadCaseForces(index),
      start: () => {
        const run = model.startSolve(RELATIVE_TOLERANCE);
        log(`[2d] preconditioner: ${run.preconditioner}`);
        return run;
      },
      cg: {
        initialBudget: iterationLimit ?? defaultIterationLimit(model.dofCount),
        logEvery: LOG_EVERY,
        tag: "[2d]",
        started,
      },
      askToContinue,
      log,
      converged: convergedLine("[2d]"),
      read: (solution, _forces, index) => {
        const dofs = solution.displacements;
        const centreStress = Float64Array.from(model.stresses(dofs));
        const vonMises = new Float64Array(model.triangleCount);
        for (let t = 0; t < vonMises.length; t++)
          vonMises[t] = centreStress[PLANE_STRESS_STRIDE * t + VON_MISES];
        return {
          displacements: Float64Array.from(dofs),
          translations: Float64Array.from(model.translations(dofs)),
          nodeCoordinates: Float64Array.from(model.nodeCoordinates),
          centreStress,
          cornerStress: Float64Array.from(model.cornerStresses(dofs)),
          stressTensors: Float64Array.from(model.stressTensors(dofs)),
          vonMises,
          reactions: parseReactions(
            model.supportReactions(solution, index),
            input.supports.length,
          ),
          iterations: solution.iterations,
        };
      },
    });
  } finally {
    release(model);
  }
}

// The model's load cases. It has the first one's loads already.
async function addPlaneCases(
  model: PlaneModel,
  cases: SolveCases<PlaneLoads>,
): Promise<void> {
  for (let index = 0; index < cases.count; index++)
    await cases.of(index, () => {
      if (index > 0) addPlaneLoads(model, cases.loads(index));
      // A weight counts in an optimization only.
      model.closeLoadCase(1);
    });
}
