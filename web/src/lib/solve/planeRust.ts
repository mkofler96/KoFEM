// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D plane stress / plane strain solve (KOF-520) through the Rust
// finite-element module (crates/kofem-wasm PlaneModel). There is no C++
// reference for this path; web/tests/integration/plane-rust.test.mjs checks it
// against closed-form solutions.
//
// The payload (PlaneSolveInput) is one 2D model: a triangulation of a planar
// face or cut plane in 3D coordinates with the plane's frame (KOF-521 builds
// both), and loads and supports on groups of its boundary edges (KOF-523 maps
// the 3D face picks to them).
//
//   idealisation  "plane_stress" | "plane_strain"
//   thickness     t in mm: the plate thickness under plane stress, the depth
//                 under plane strain. Element stiffness and edge loads are
//                 totals over t, so a pressure gives stresses independent of
//                 t and a total force gives stresses proportional to 1/t.
//   elementOrder  1 (3-node triangles) or 2 (6-node; the edge midpoints are
//                 generated in Rust, after the vertices, in the order the
//                 edges first appear: triangle by triangle, edges 0–1, 1–2,
//                 2–0)
//   frame         { origin, u, v, normal }: an orthonormal frame with
//                 normal = u × v. Every vertex must lie on the plane; Rust
//                 projects it onto (u, v). All 2D input and output is in this
//                 frame: ux along u, uy along v, σxx = σuu, σyy = σvv.
//   mesh          { vertices: x, y, z per vertex; triangles: three vertex
//                 indices each; materialOfTriangle: an index into materials }
//   materials     [{ young_modulus, poisson_ratio }]: one per body, so
//                 per-body materials are a materialOfTriangle per body
//   edgeGroups    [{ edges: [[vertex, vertex], …] }]: boundary edges
//   supports      [{ group, ux?, uy? }]: hold every node of the group's
//                 edges at the given value (0 for fixed); an absent
//                 component stays free
//   loads         [{ group, kind: "force", force: [Fu, Fv] }]: a total force
//                 in N spread over the group by edge length, or
//                 [{ group, kind: "pressure", pressure }]: N/mm² normal to
//                 each edge, positive pushing into the part

import type {
  PlaneModel,
  PlaneSettings,
  SolveRun,
} from "../../wasm/fem/kofem_wasm.js";
import { iterateToConvergence, type ContinuationPrompt } from "./cgRun.js";
import { release } from "./rustFailure.js";

type Vec3 = [number, number, number];

export type PlaneIdealisation = "plane_stress" | "plane_strain";

export interface PlaneFrameInput {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
}

export interface PlaneSupport {
  group: number;
  ux?: number;
  uy?: number;
}

export type PlaneLoad =
  | { group: number; kind: "force"; force: [number, number] }
  | { group: number; kind: "pressure"; pressure: number };

export interface PlaneSolveInput {
  idealisation: PlaneIdealisation;
  thickness: number;
  elementOrder: 1 | 2;
  frame: PlaneFrameInput;
  mesh: {
    vertices: readonly number[];
    triangles: readonly number[];
    materialOfTriangle: readonly number[];
  };
  materials: readonly { young_modulus: number; poisson_ratio: number }[];
  edgeGroups: readonly { edges: readonly (readonly [number, number])[] }[];
  supports: readonly PlaneSupport[];
  loads: readonly PlaneLoad[];
}

// Values per stress state in centreStress and cornerStress (the Rust
// module's PLANE_STRESS_STRIDE): σxx, σyy, τxy, σzz, εzz, von Mises, then
// the principal stresses σ1 ≥ σ2 ≥ σ3.
export const PLANE_STRESS_STRIDE = 9;
const VON_MISES = 5;

export interface PlaneSolveResult {
  // ux, uy per node in the plane's frame: the vertices, then (order 2) the
  // edge midpoints.
  displacements: Float64Array;
  // The same displacements in x, y, z, three per node.
  translations: Float64Array;
  // x, y, z of every node.
  nodeCoordinates: Float64Array;
  // PLANE_STRESS_STRIDE values per triangle at its centre.
  centreStress: Float64Array;
  // PLANE_STRESS_STRIDE values per triangle corner, three per triangle.
  cornerStress: Float64Array;
  // σxx, σyy, σzz, τxy, τyz, τzx in x, y, z per triangle corner: the
  // layout the solid path's stress tensors have.
  stressTensors: Float64Array;
  // Von Mises per triangle at its centre, σzz included.
  vonMises: Float64Array;
  // Each support's reaction (Fu, Fv) and the applied load, totals over t.
  reactions: { supports: [number, number][]; applied: [number, number] };
  iterations: number;
}

// The Rust module's classes the 2D solve needs, passed in so the worker and
// the node-side tests can each load the module their own way.
export interface PlaneFemModule {
  PlaneModel: typeof PlaneModel;
  PlaneSettings: typeof PlaneSettings;
}

// The shell solve's stopping rule: ‖f − K·u‖ / ‖f‖ below 1e-10.
const RELATIVE_TOLERANCE = 1e-10;
const LOG_EVERY = 100;

// IC(0)-preconditioned CG on a 2D mesh needs O(√n) iterations; this budget
// is the shell solve's, max(20000, 400·∛n), which covers it.
function defaultIterationLimit(dofCount: number): number {
  return Math.max(20000, Math.floor(400 * Math.cbrt(dofCount)));
}

// Build the Rust model and its load case. The caller frees it.
function createPlaneModel(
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
    for (const group of input.edgeGroups)
      model.addEdgeGroup(Uint32Array.from(group.edges.flat()));
    for (const support of input.supports)
      model.addSupport(support.group, support.ux, support.uy);
    input.loads.forEach((load, index) => addLoad(model, load, index));
  } catch (err) {
    release(model);
    throw err;
  }
  return model;
}

function addLoad(model: PlaneModel, load: PlaneLoad, index: number): void {
  // The payload crosses a worker boundary untyped; its kind is checked here.
  const kind: string = load.kind;
  switch (load.kind) {
    case "force":
      model.addForce(load.group, load.force[0], load.force[1]);
      return;
    case "pressure":
      model.addPressure(load.group, load.pressure);
      return;
    default:
      throw new Error(
        `2D model: load ${index} has the unknown kind "${kind}"; expected "force" or "pressure"`,
      );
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
    model.checkLoadCase();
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
  const model = createPlaneModel(fem, input);
  try {
    const started = performance.now();
    const nonzeros = model.assemble();
    log(
      `[2d] Rust ${input.idealisation.replace("_", " ")} solve: ${model.nodeCount} nodes, ` +
        `${model.triangleCount} triangles of order ${input.elementOrder}, t = ${input.thickness} mm; ` +
        `${input.supports.length} supports, ${input.loads.length} loads; ` +
        `${nonzeros} stiffness entries assembled`,
    );
    const run: SolveRun = model.startSolve(RELATIVE_TOLERANCE);
    let finished = false;
    try {
      log(`[2d] preconditioner: ${run.preconditioner}`);
      await iterateToConvergence(
        run,
        {
          initialBudget:
            iterationLimit ?? defaultIterationLimit(model.dofCount),
          logEvery: LOG_EVERY,
          tag: "[2d]",
          started,
        },
        askToContinue,
        log,
      );
      finished = true;
      const solution = run.finish();
      try {
        const dofs = solution.displacements;
        const centreStress = Float64Array.from(model.stresses(dofs));
        const vonMises = new Float64Array(model.triangleCount);
        for (let t = 0; t < vonMises.length; t++)
          vonMises[t] = centreStress[PLANE_STRESS_STRIDE * t + VON_MISES];
        const flatReactions = model.supportReactions(solution);
        const supports: [number, number][] = input.supports.map((_, s) => [
          flatReactions[2 * s],
          flatReactions[2 * s + 1],
        ]);
        const applied: [number, number] = [
          flatReactions[2 * input.supports.length],
          flatReactions[2 * input.supports.length + 1],
        ];
        const seconds = (performance.now() - started) / 1000;
        log(
          `[2d] converged: ${solution.iterations} iterations, relative residual ` +
            `${solution.relativeResidual.toExponential(3)}, ${seconds.toFixed(2)} s`,
        );
        return {
          displacements: Float64Array.from(dofs),
          translations: Float64Array.from(model.translations(dofs)),
          nodeCoordinates: Float64Array.from(model.nodeCoordinates),
          centreStress,
          cornerStress: Float64Array.from(model.cornerStresses(dofs)),
          stressTensors: Float64Array.from(model.stressTensors(dofs)),
          vonMises,
          reactions: { supports, applied },
          iterations: solution.iterations,
        };
      } finally {
        release(solution);
      }
    } finally {
      // finish() consumes the run; free it only when it was not reached.
      if (!finished) release(run);
    }
  } finally {
    release(model);
  }
}
