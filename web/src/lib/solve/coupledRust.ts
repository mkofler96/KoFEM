// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mixed solid + shell static solve through the Rust finite-element module
// (crates/kofem-wasm MixedModel, KOF-308): tets and Kirchhoff shell facets or
// beams over one node pool, joined by the coupling set the shell idealisation,
// the beam joints and the user's surface-to-point couplings produce. It reads
// the arguments { mesh, coupling, bcs, matJson, elementOrder } built by
// buildCoupledEngineInputs or prepareAutoCoupledSolve. The tests compare its
// results with the stored results of the same arguments
// (web/tests/fixtures/engine-solves, coupled-rust.test.mjs).
//
// Arguments:
//   mesh      { vertices, tets, triangles, thicknesses?, attributes?,
//               shell_attributes?, beams? } — 0-based pool indices; thicknesses
//               one per triangle; attributes / shell_attributes 1-based
//               material indices per tet / per triangle; beams the beam
//               elements in place of shell facets (KOF-550), as
//               MixedModel.addBeams takes them
//   coupling  { ref, offsets, solid, mpc, dof_mask, weights?, relaxation }
//   bcs       { fixed_dofs, prescribed_dofs, prescribed_vals, load_dofs,
//               load_vals } — DOF = 6·pool node + component (u, v, w, θx, θy, θz)
//   matJson   { solid, shell }: each one { young_modulus, poisson_ratio }
//             or an ARRAY of them selected by the matching attributes
//   elementOrder  1 (linear) or 2 (quadratic tets, KOF-553; see MixedOrder)

import type { ElementStress } from "../stressFields.js";
import type { SurfaceLoad } from "../../workers/solverTypes.js";
import type { BeamArrays } from "./beams.js";
import type { Couplings, MixedModel } from "../../wasm/fem/kofem_wasm.js";
import type { ContinuationPrompt } from "./cgRun.js";
import {
  convergedLine,
  loadsNote,
  oneCase,
  onlyResult,
  solveOnSharedSystem,
  type SolveCases,
} from "./loadCaseRun.js";
import type { EngineCoupledBcs, EngineCoupling } from "./coupled.js";
import { defaultShellIterationLimit } from "./shellRust.js";
import {
  readReactions,
  type ReactionSummary,
  type SupportOwners,
} from "./reactions.js";
import { release } from "./rustFailure.js";
import { surfaceLoadValues } from "./surfaceLoadValues.js";

// The stopping rule: ‖f − K·u‖ / ‖f‖ below 1e-10, as for the pure-shell solve
// (shellRust.ts).
const RELATIVE_TOLERANCE = 1e-10;
// Progress is logged every this many iterations.
const LOG_EVERY = 100;

// The preconditioners the Rust mixed solve offers. IC(0) runs unless AMG is
// chosen and covers the model; it falls back to symmetric Gauss–Seidel when no
// diagonal shift lets it factor.
export type MixedPreconditionerName =
  "amg" | "incomplete-cholesky" | "gauss-seidel";

// The Rust module's classes the mixed solve needs, passed in so the worker and
// the node-side tests can each load the module their own way.
export interface MixedFemModule {
  MixedModel: typeof MixedModel;
  Couplings: typeof Couplings;
}

// The tetrahedra's order. At order 2 Rust adds one node per tet edge and
// brings it along with the supports and couplings, which name vertices; the
// forces are then `pointLoads` and the `poolSurfaceLoads` Rust integrates over
// the 6-node faces, in place of `bcs`' loads, which lump surface loads onto
// the corners.
export type MixedOrder =
  | { elementOrder: 1 }
  | {
      elementOrder: 2;
      pointLoads: Pick<EngineCoupledBcs, "load_dofs" | "load_vals">;
      poolSurfaceLoads: SurfaceLoad[];
    };

/** What loads a mixed model in one load case. */
export type MixedLoads = MixedOrder & { bcs: EngineCoupledBcs };

export type CoupledEngineArgs = MixedLoads & {
  mesh: {
    vertices: Float64Array;
    tets: Int32Array;
    triangles: Int32Array;
    thicknesses?: Float64Array;
    attributes?: Int32Array;
    shell_attributes?: Int32Array;
    beams?: BeamArrays;
  };
  coupling: EngineCoupling;
  matJson: string;
};

export interface CoupledSolveResult {
  // Three translations per pool node.
  displacements: Float64Array;
  // Three rotations per pool node, zero at a node of the solid alone.
  rotations: Float64Array;
  // One von Mises stress per tet, then one surface stress per shell facet.
  von_mises_tets: Float64Array;
  von_mises_tris: Float64Array;
  // The stress tensor of every tet, and of every shell facet on each surface.
  stress_tets: Float64Array;
  stress_tris: ElementStress;
  iterations: number;
  // Each support's reaction; null when the caller named no supports.
  reactions: ReactionSummary | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNumber(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`${what} must be a finite number, got ${String(value)}`);
  return value;
}

// One domain's materials as (E, ν) pairs plus a 0-based material per element,
// from a material object or array and its 1-based attributes: `mat.solid` with
// `mesh.attributes`, `mat.shell` with `mesh.shell_attributes`. Several
// materials need attributes: there is no default material for an element that
// names none.
function readDomainMaterials(
  material: unknown,
  attributes: Int32Array | undefined,
  elementCount: number,
  domain: "solid" | "shell",
  attributesName: string,
  element: string,
): { pairs: Float64Array; materialOf: Uint32Array; count: number } {
  if (material === undefined || material === null)
    throw new Error(`coupled: the ${domain} material is missing`);
  const list: unknown[] = Array.isArray(material) ? material : [material];
  if (list.length === 0)
    throw new Error(
      `coupled: mat.${domain} is an empty material array — at least one material is required`,
    );
  const pairs = new Float64Array(2 * list.length);
  list.forEach((entry, index) => {
    const label = `coupled: ${domain} material ${index + 1}`;
    if (!isRecord(entry)) throw new Error(`${label} must be an object`);
    pairs[2 * index] = requireNumber(
      entry.young_modulus,
      `${label} young_modulus`,
    );
    pairs[2 * index + 1] = requireNumber(
      entry.poisson_ratio,
      `${label} poisson_ratio`,
    );
  });
  const materialOf = new Uint32Array(elementCount);
  if (attributes === undefined || attributes.length === 0) {
    if (list.length > 1 && elementCount > 0)
      throw new Error(
        `coupled: ${list.length} ${domain} materials were given but no ${attributesName} ` +
          `to select one per ${element}`,
      );
  } else {
    if (attributes.length !== elementCount)
      throw new Error(
        `coupled: ${attributes.length} ${attributesName} for ${elementCount} ${element}s`,
      );
    attributes.forEach((attribute, index) => {
      if (
        !Number.isInteger(attribute) ||
        attribute < 1 ||
        attribute > list.length
      )
        throw new Error(
          `coupled: ${element} ${index} selects ${domain} material ${attribute}, outside 1..${list.length}`,
        );
      materialOf[index] = attribute - 1;
    });
  }
  return { pairs, materialOf, count: list.length };
}

function requireIndices(
  values: Int32Array,
  what: string,
  limit: number,
): Uint32Array {
  values.forEach((value, index) => {
    if (value < 0 || value >= limit)
      throw new Error(
        `coupled: ${what}[${index}] = ${value} is out of range [0, ${limit})`,
      );
  });
  return Uint32Array.from(values);
}

// The supports as the Rust solve takes them: one list of prescribed DOFs,
// fixed ones at zero.
function readSupports(bcs: EngineCoupledBcs, dofCount: number) {
  if (bcs.prescribed_dofs.length !== bcs.prescribed_vals.length)
    throw new Error(
      `coupled: ${bcs.prescribed_dofs.length} bcs.prescribed_dofs but ` +
        `${bcs.prescribed_vals.length} bcs.prescribed_vals — one value per prescribed DOF`,
    );
  const fixedDofs = requireIndices(
    Int32Array.from([...bcs.fixed_dofs, ...bcs.prescribed_dofs]),
    "bcs fixed/prescribed DOF",
    dofCount,
  );
  const fixedValues = Float64Array.from([
    ...Array.from(bcs.fixed_dofs, () => 0),
    ...bcs.prescribed_vals,
  ]);
  return { fixedDofs, fixedValues };
}

// One surface load on solid faces, integrated by Rust over the faces of the
// quadratic tets into `forces` (6 per node).
function addSolidSurfaceLoad(
  model: MixedModel,
  forces: Float64Array,
  surfaceLoad: SurfaceLoad,
  index: number,
): void {
  const triangles: number[] = [];
  surfaceLoad.faces.forEach((face, faceIndex) => {
    if (face.length !== 3)
      throw new Error(
        `coupled: surface load ${index}, face ${faceIndex} has ${face.length} nodes — ` +
          "a load on quadratic tetrahedra acts on their triangular faces",
      );
    triangles.push(...face);
  });
  model.addSurfaceLoad(
    forces,
    index,
    Uint32Array.from(triangles),
    surfaceLoad.type,
    surfaceLoadValues(surfaceLoad, index),
  );
}

// The dense load vector of a load case on `model`, 6 per node.
export function mixedForces(
  model: MixedModel,
  loads: MixedLoads,
): Float64Array {
  const { load_dofs, load_vals } =
    loads.elementOrder === 1 ? loads.bcs : loads.pointLoads;
  if (load_dofs.length !== load_vals.length)
    throw new Error(
      `coupled: ${load_dofs.length} load DOFs but ${load_vals.length} load values`,
    );
  const { dofCount } = model;
  const forces = new Float64Array(dofCount);
  load_dofs.forEach((dof, index) => {
    if (dof < 0 || dof >= dofCount)
      throw new Error(
        `coupled: load DOF ${dof} is out of range [0, ${dofCount})`,
      );
    forces[dof] += requireNumber(
      load_vals[index],
      `coupled: load value ${index}`,
    );
  });
  if (loads.elementOrder === 2)
    loads.poolSurfaceLoads.forEach((surfaceLoad, index) =>
      addSolidSurfaceLoad(model, forces, surfaceLoad, index),
    );
  return forces;
}

// A mixed model read from the arguments, not yet assembled, with its couplings
// and supports.
export interface MixedModelInputs {
  model: MixedModel;
  couplings: Couplings;
  fixedDofs: Uint32Array;
  fixedValues: Float64Array;
  solid: { count: number };
  shell: { count: number };
}

// Read the arguments into a Rust mixed model and its couplings. The caller
// frees both.
export function createMixedModel(
  fem: MixedFemModule,
  args: CoupledEngineArgs,
): MixedModelInputs {
  const { mesh, coupling, bcs } = args;
  if (
    mesh.vertices.length % 3 !== 0 ||
    mesh.tets.length % 4 !== 0 ||
    mesh.triangles.length % 3 !== 0
  )
    throw new Error(
      `coupled: bad mesh array lengths (${mesh.vertices.length} coordinates, ` +
        `${mesh.tets.length} tet indices, ${mesh.triangles.length} triangle indices)`,
    );
  const nodeCount = mesh.vertices.length / 3;
  const tetCount = mesh.tets.length / 4;
  const triangleCount = mesh.triangles.length / 3;

  const mat = JSON.parse(args.matJson) as unknown;
  if (!isRecord(mat))
    throw new Error("coupled: matJson must hold an object { solid, shell }");
  const solid = readDomainMaterials(
    mat.solid,
    mesh.attributes,
    tetCount,
    "solid",
    "mesh.attributes",
    "tet",
  );
  const shell = readDomainMaterials(
    mat.shell,
    mesh.shell_attributes,
    triangleCount,
    "shell",
    "mesh.shell_attributes",
    "triangle",
  );
  // Every shell facet needs its thickness; a model without facets may omit
  // the field.
  const thicknessCount = (mesh.thicknesses ?? []).length;
  if (thicknessCount !== triangleCount)
    throw new Error(
      `coupled: ${thicknessCount} mesh.thicknesses for ${triangleCount} shell triangles — ` +
        "every shell facet needs its thickness",
    );
  if (coupling.offsets.length !== coupling.ref.length + 1)
    throw new Error(
      `coupled: ${coupling.ref.length} couplings need ${coupling.ref.length + 1} offsets, ` +
        `got ${coupling.offsets.length}`,
    );

  const model = new fem.MixedModel(
    mesh.vertices,
    requireIndices(mesh.tets, "mesh.tets", nodeCount),
    solid.materialOf,
    solid.pairs,
    requireIndices(mesh.triangles, "mesh.triangles", nodeCount),
    mesh.thicknesses === undefined ? new Float64Array(0) : mesh.thicknesses,
    triangleCount > 0 ? shell.materialOf : new Uint32Array(0),
    shell.pairs,
    args.elementOrder,
  );
  try {
    const { beams } = mesh;
    if (beams !== undefined)
      model.addBeams(
        requireIndices(
          Int32Array.from(beams.elements),
          "mesh.beams.elements",
          nodeCount,
        ),
        beams.sectionY,
        beams.sections,
        beams.sectionOf,
        beams.materialOf,
        beams.materials,
      );
    const { fixedDofs, fixedValues } = readSupports(bcs, model.dofCount);
    const couplings = new fem.Couplings(
      requireIndices(coupling.ref, "coupling.ref", nodeCount),
      requireIndices(
        coupling.offsets,
        "coupling.offsets",
        coupling.solid.length + 1,
      ),
      requireIndices(coupling.solid, "coupling.solid", nodeCount),
      coupling.mpc,
      Uint32Array.from(coupling.dof_mask),
      // Weights are optional in the coupling set; empty means equal weights.
      coupling.weights ?? new Float64Array(0),
      requireNumber(coupling.relaxation, "coupling.relaxation"),
    );
    return {
      model,
      couplings,
      fixedDofs,
      fixedValues,
      solid: { count: solid.count },
      shell: { count: shell.count },
    };
  } catch (error) {
    release(model);
    throw error;
  }
}

export async function solveCoupledInRust(
  fem: MixedFemModule,
  args: CoupledEngineArgs,
  preconditioner: MixedPreconditionerName,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
  supports?: SupportOwners,
): Promise<CoupledSolveResult> {
  return onlyResult(
    await solveCoupledCasesInRust(
      fem,
      args,
      oneCase(args),
      preconditioner,
      iterationLimit,
      askToContinue,
      log,
      supports,
    ),
  );
}

// The solve under every load case; the supports are those of `args`.
export async function solveCoupledCasesInRust(
  fem: MixedFemModule,
  args: CoupledEngineArgs,
  cases: SolveCases<MixedLoads>,
  preconditioner: MixedPreconditionerName,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
  // Which support holds each pool DOF; callers that report no reactions (the
  // stored-reference tests, the example generators) leave it out.
  supports?: SupportOwners,
): Promise<CoupledSolveResult[]> {
  const { mesh, coupling, bcs } = args;
  const { model, couplings, fixedDofs, fixedValues, solid } = createMixedModel(
    fem,
    args,
  );
  const nodeCount = model.vertexCount;
  const tetCount = mesh.tets.length / 4;
  const triangleCount = mesh.triangles.length / 3;
  try {
    const started = performance.now();
    const nonzeros = model.assemble();
    log(
      `[coupled] Rust solve: ${nodeCount} nodes, ${tetCount} tets (order ${args.elementOrder}) ` +
        `(${solid.count} material${solid.count === 1 ? "" : "s"}), ${triangleCount} shell facets, ` +
        (mesh.beams === undefined
          ? ""
          : `${mesh.beams.elements.length / 2} beam elements, `) +
        `${coupling.ref.length} couplings, ${fixedDofs.length} constrained DOFs, ` +
        `${loadsNote(cases, bcs.load_dofs.length)}; ${nonzeros} stiffness entries assembled`,
    );
    return await solveOnSharedSystem({
      cases,
      forces: (loads) => mixedForces(model, loads),
      start: (forces) => {
        const run = model.startSolve(
          couplings,
          fixedDofs,
          fixedValues,
          forces,
          RELATIVE_TOLERANCE,
          preconditioner,
        );
        log(`[coupled] preconditioner: ${run.preconditioner}`);
        return run;
      },
      cg: {
        // cgIterationLimit is optional in the solve message; absent means the
        // default budget.
        initialBudget:
          iterationLimit === undefined
            ? defaultShellIterationLimit(model.dofCount)
            : iterationLimit,
        logEvery: LOG_EVERY,
        tag: "[coupled]",
        started,
      },
      askToContinue,
      log,
      converged: convergedLine("[coupled]"),
      read: (solution, forces) => {
        const dofs = solution.displacements;
        // One triple per node: the pool vertices, then on a quadratic mesh
        // its edge nodes, which no caller names.
        return {
          displacements: Float64Array.from(model.translations(dofs)).slice(
            0,
            3 * nodeCount,
          ),
          rotations: Float64Array.from(model.rotations(dofs)).slice(
            0,
            3 * nodeCount,
          ),
          von_mises_tets: Float64Array.from(model.vonMisesTets(dofs)),
          von_mises_tris: Float64Array.from(model.vonMisesTris(dofs)),
          stress_tets: model.stressTensorsTets(dofs),
          stress_tris: {
            top: model.stressTensorsTris(dofs, "top"),
            middle: model.stressTensorsTris(dofs, "middle"),
            bottom: model.stressTensorsTris(dofs, "bottom"),
          },
          iterations: solution.iterations,
          reactions:
            supports === undefined
              ? null
              : readReactions(model, solution, forces, supports),
        };
      },
    });
  } finally {
    release(couplings);
    release(model);
  }
}
