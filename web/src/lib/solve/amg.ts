// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Static solve through the Rust finite-element module (crates/kofem-wasm) with
// the smoothed-aggregation multigrid (AMG) or the symmetric Gauss–Seidel
// preconditioner, and the rule for which models it covers (the same for both:
// amgUnavailableReason). The Rust module handles linear and quadratic
// tetrahedra and hexahedra (alone or mixed) with per-body materials, supports
// (fixed, roller, prescribed), nodal loads and surface loads on triangular and
// quadrilateral faces, surface-to-point couplings on linear and quadratic
// tetrahedra, and constraint (MPC) ties on all of these (KOF-318; only Rust
// solves them). Shells mixed with tets take the Rust mixed solve
// (coupledRust.ts, linear tets only; beams with solids take linear or
// quadratic tets there) with AMG too. Pure-shell models take the
// Rust shell solve (shellRust.ts), and bodies solved as shells and couplings
// AMG cannot take go to the coupled solver, both preconditioned with
// incomplete Cholesky.
//
// The inputs are built by the helpers the stored reference results were
// recorded through (packSolveMesh, resolveMaterials, groupDirichlet,
// groupPointLoads, surfaceLoadsToVertices for the solid solve;
// buildCoupledEngineInputs for a model with couplings), so the Rust-vs-stored
// tests (web/tests/integration/amg-solid.test.mjs, amg-coupling.test.mjs)
// compare the same model.

import type {
  BodyAcceleration,
  Constraint,
  Element,
  LargeDeformation,
  Load,
  Material,
  ModelLoads,
  Node,
  Property,
  SolveModel,
  SurfaceLoad,
  TemperatureLoad,
} from "../../workers/solverTypes.js";
import type {
  Couplings,
  ElasticModel,
  ElasticSolution,
  SolveOptions,
  SolveRun,
  MasterFaces,
  Ties,
} from "../../wasm/fem/kofem_wasm.js";
import type { ConstraintTies } from "../tieConstraints.js";
import type {
  ContactDefinition,
  ContactResult,
  GeneralContactReport,
  GeneralContactSetting,
} from "../contact.js";
import type { SolveRoute } from "./route.js";
import { bodyForces, elementDensities } from "./bodyLoad.js";
import {
  groupDirichlet,
  groupPointLoads,
  packSolveMesh,
  resolveMaterials,
  type VertexIndexer,
} from "../solveMeshPacking.js";
import { surfaceLoadsToVertices } from "./bcs.js";
import { rustTieTables } from "./solid.js";
import { shellMarkedBodies } from "./autoShell.js";
import { elementOrderOf } from "./messageDefaults.js";
import type { EngineCoupledBcs, EngineCoupling } from "./coupled.js";
import type { ContinuationPrompt } from "./cgRun.js";
import {
  eachCase,
  oneCase,
  onlyResult,
  solveOnSharedSystem,
  type SolveCases,
} from "./loadCaseRun.js";
import { reportStage, type StageLog } from "../analysisProgress.js";
import { uniformStress, type ElementStress } from "../stressFields.js";
import { thermalInputs, type EvaluateField } from "./thermal.js";
import {
  readReactions,
  supportOwners,
  type ReactionSummary,
  type SupportOwners,
} from "./reactions.js";
import { release } from "./rustFailure.js";
import { surfaceLoadValues } from "./surfaceLoadValues.js";
import {
  ContactTravelError,
  ContactUnheldError,
  contactPairRefusal,
  contactPairs,
  readContact,
  runContactSolve,
  type ContactFemModule,
} from "./contactRun.js";
import {
  bodyOfNode,
  contactTravelMessage,
  contactUnheldMessage,
} from "./rigidBody.js";
import {
  largeDeformationLawNames,
  runLargeDeformationSolve,
} from "./largeDeformation.js";
import type { MaterialLaw } from "../materialLaw.js";
import { tr } from "../../i18n/useLocale.js";
import { solveMessages } from "../../i18n/messages/solve.js";

export type { ContinuationPrompt } from "./cgRun.js";

// The methods of the Rust solid solve.
export type SolverMethod = "amg" | "gauss-seidel";

// The method a Solve panel choice names: the solid solve's two, or the
// incomplete Cholesky IC(0) preconditioner of the shell, mixed and plane solves.
/** How a CG solve ended; the residual is ‖f − K·u‖ / ‖f‖. */
export interface Convergence {
  iterations: number;
  relativeResidual: number;
  tolerance: number;
}

export type Preconditioner = SolverMethod | "incomplete-cholesky";

// The options the Solve panel offers, AMG first as the recommended one.
const PANEL_METHODS: readonly Preconditioner[] = [
  "amg",
  "gauss-seidel",
  "incomplete-cholesky",
];

// The method in words for the solve log.
const METHOD_LABEL: Record<SolverMethod, string> = {
  amg: "AMG",
  "gauss-seidel": "Gauss–Seidel",
};

export function isSolverMethod(value: unknown): value is SolverMethod {
  return value === "amg" || value === "gauss-seidel";
}

export function isPreconditioner(value: unknown): value is Preconditioner {
  return isSolverMethod(value) || value === "incomplete-cholesky";
}

// Why the AMG solver cannot take this model, in words for the user, or null
// when it can. Shared by the Solve panel (to say so before the solve) and the
// worker (to route the solve), so the two cannot disagree.
export function amgUnavailableReason(model: {
  elements: Element[];
  properties: Property[];
  elementOrder: number;
  couplingCount: number;
}): string | null {
  if (model.elementOrder !== 1 && model.elementOrder !== 2)
    return tr(solveMessages).amgOrder;
  const shellCount = model.elements.filter(
    (element) => element.type === "CTRIA3",
  ).length;
  if (shellCount > 0 && shellCount === model.elements.length)
    return tr(solveMessages).amgShellOnly;
  if (
    model.elements.some(
      (element) =>
        element.type !== "CTETRA" &&
        element.type !== "CHEXA" &&
        element.type !== "CTRIA3",
    )
  )
    return tr(solveMessages).amgElementTypes;
  // Shells mixed with tets take the Rust mixed solve (coupledRust.ts), which is
  // linear tets + shell facets with every coupling; routeSolve refuses element
  // order 2 on these models.
  if (shellCount > 0)
    return model.elements.some((element) => element.type === "CHEXA")
      ? tr(solveMessages).amgShellsWithHexes
      : null;
  // The coupled model is built by the coupled solver's input builder, which
  // takes tetrahedra only.
  if (
    model.couplingCount > 0 &&
    model.elements.some((element) => element.type === "CHEXA")
  )
    return tr(solveMessages).amgCouplings;
  if (shellMarkedBodies(model.properties).length > 0)
    return tr(solveMessages).amgShellBodies;
  return null;
}

// amgUnavailableReason on a solve model of either kind. A 2D model's
// multigrid would need 2D rigid modes.
export function modelAmgReason(model: SolveModel): string | null {
  if (model.kind === "plane") return tr(solveMessages).plane2dUnsupported;
  return amgUnavailableReason({
    elements: model.elements,
    properties: model.properties,
    elementOrder: elementOrderOf(model),
    couplingCount: (model.couplings ?? []).length,
  });
}

// Whether the route solves shell facets or a 2D model: the solves that
// precondition with incomplete Cholesky, and have no Gauss–Seidel.
function icRoute(route: SolveRoute, elements: readonly Element[]): boolean {
  return (
    route.path === "plane" ||
    route.path === "shell" ||
    route.path === "auto-shell" ||
    elements.some((element) => element.type === "CTRIA3")
  );
}

// Why the route cannot solve with the method, in words for the user, or null
// when it can. AMG takes a model when amgReason is null; the solid solve also
// takes Gauss–Seidel, the shell, mixed and plane solves incomplete Cholesky.
function methodUnavailableReason(
  method: Preconditioner,
  route: SolveRoute,
  amgReason: string | null,
  elements: readonly Element[],
): string | null {
  const text = tr(solveMessages);
  switch (method) {
    case "amg":
      return amgReason;
    case "gauss-seidel":
      if (route.path === "plane") return text.plane2dUnsupported;
      return icRoute(route, elements) ? text.gaussSeidelShells : null;
    case "incomplete-cholesky":
      return icRoute(route, elements) ? null : text.incompleteCholeskySolids;
    default: {
      const unknown: never = method;
      throw new Error(`solver method ${JSON.stringify(unknown)} is unknown`);
    }
  }
}

export interface SolverOption {
  method: Preconditioner;
  // Why the model cannot solve with it, or null when it can.
  unavailable: string | null;
  // AMG where the model runs it: far fewer iterations on large, thin models.
  recommended: boolean;
}

// The Solve panel's methods for a routed model, each with why the model
// cannot run it, and the selected one: the choice, else the first it runs.
export function solverChoice(
  chosen: Preconditioner | null,
  route: SolveRoute,
  amgReason: string | null,
  elements: readonly Element[],
): { options: SolverOption[]; selected: SolverOption } {
  const options = PANEL_METHODS.filter(
    (method) =>
      method !== "incomplete-cholesky" ||
      chosen === method ||
      icRoute(route, elements),
  ).map((method): SolverOption => {
    const unavailable = methodUnavailableReason(
      method,
      route,
      amgReason,
      elements,
    );
    return {
      method,
      unavailable,
      recommended: method === "amg" && unavailable === null,
    };
  });
  const selected =
    chosen === null
      ? options.find((option) => option.unavailable === null)
      : options.find((option) => option.method === chosen);
  if (selected === undefined)
    throw new Error(
      `solverChoice: no method on the ${route.path} route for ${JSON.stringify(chosen)}`,
    );
  return { options, selected };
}

// The requested method, or the panel's refusal when the route cannot run it.
export function solvePreconditioner(
  requested: Preconditioner,
  route: SolveRoute,
  amgReason: string | null,
  elements: readonly Element[],
): Preconditioner {
  const reason = methodUnavailableReason(requested, route, amgReason, elements);
  if (reason === null) return requested;
  throw new Error(
    tr(solveMessages).methodNotAvailable(preconditionerName(requested), reason),
  );
}

// The method's name in the Solve panel's list.
export function preconditionerName(method: Preconditioner): string {
  const text = tr(solveMessages);
  switch (method) {
    case "amg":
      return text.methodAmg;
    case "gauss-seidel":
      return text.methodGaussSeidel;
    case "incomplete-cholesky":
      return text.methodIncompleteCholesky;
    default: {
      const unknown: never = method;
      throw new Error(`solver method ${JSON.stringify(unknown)} is unknown`);
    }
  }
}

export function preconditionerLabel(preconditioner: Preconditioner): string {
  return preconditioner === "incomplete-cholesky"
    ? tr(solveMessages).incompleteCholesky
    : METHOD_LABEL[preconditioner];
}

// The classes of the Rust module the solve needs, passed in so the worker and
// the node-side tests can each load the module their own way.
export interface FemModule {
  ElasticModel: typeof ElasticModel;
  SolveOptions: typeof SolveOptions;
}

// The solid solve needs the tie tables too, for constraint ties, the
// formula evaluator for a temperature change, and the contact pairs.
export interface SolidFemModule extends FemModule, ContactFemModule {
  Ties: typeof Ties;
  MasterFaces: typeof MasterFaces;
  evaluateFieldExpression: EvaluateField;
}

// The coupled solve needs the coupling set too.
export interface CoupledFemModule extends FemModule {
  Couplings: typeof Couplings;
}

export interface AmgSolidModel {
  nodes: Node[];
  elements: Element[];
  materials: Material[];
  properties: Property[];
  constraints: Constraint[];
  loads: Load[];
  surfaceLoads?: SurfaceLoad[];
  // A temperature change over the model; absent or null: none.
  temperature?: TemperatureLoad | null;
  // The bodies' weight and inertia; absent or null: none.
  acceleration?: BodyAcceleration | null;
  // The constraint ties of the model's "mpc" connections and their master
  // faces (weldTies), in original node ids; absent when it has none.
  constraintTies?: ConstraintTies;
  // Frictionless contacts; absent or empty when it has none.
  contacts?: ContactDefinition[];
  // Absent or null: off.
  generalContact?: GeneralContactSetting | null;
  // Large deformation; absent or null: the linear solve.
  largeDeformation?: LargeDeformation | null;
}

// The CG budget when the solve request names none. AMG converges in tens to a
// few hundred iterations, so reaching it is rare; when it happens the user is
// asked whether to go on.
const DEFAULT_ITERATION_LIMIT = 5000;

// The CG budget of a solve whose request names `iterationLimit` or none. The
// solve entries call this once and hand the number down.
function cgBudget(iterationLimit: number | undefined): number {
  // eslint-disable-next-line kofem/no-silent-fallback -- cgIterationLimit is optional in the solve message; absent means the solver's own budget
  return iterationLimit ?? DEFAULT_ITERATION_LIMIT;
}
// Progress is logged every this many iterations.
const LOG_EVERY = 10;
// Stop on the force residual ‖f − K·u‖ / ‖f‖, which means the same accuracy
// whatever the preconditioner (see StoppingRule in crates/kofem-fem/src/cg.rs).
const RELATIVE_TOLERANCE = 1e-6;

// Solve one all-solid model of tetrahedra and hexahedra in Rust, with elements
// of `elementOrder` (1 linear, 2 quadratic) and CG preconditioned by `method`.
// `vid` indexes element connectivity; `refVid` resolves constraint, load and
// surface-face node references (a tie maps them to their representative first).
// Returns one displacement triple per node of `model.nodes` and one von Mises
// stress per element, tets first, then hexes. Quadratic elements add edge
// (and hex face and centre) nodes inside the Rust module (10-node tetrahedra,
// 27-node hexahedra: crates/kofem-fem/src/element.rs); their displacements stay
// there. Constraint ties (`model.constraintTies`) are eliminated in the same
// solve; on quadratic elements their tied surface's edge and face nodes come
// along. Contacts (`model.contacts`, linear elements) make it a contact solve,
// which also returns the contact pressure and status of every slave node.
// `model.largeDeformation` makes it a total-Lagrangian solve over load
// increments, each material under its own law, whose stresses are Cauchy
// stresses, its contacts taken on the deformed geometry (linear tetrahedra);
// routeSolve has refused it with a constraint tie or a temperature change.
export async function solveSolidInRust(
  fem: SolidFemModule,
  model: AmgSolidModel,
  elementOrder: number,
  method: SolverMethod,
  vid: VertexIndexer,
  refVid: VertexIndexer,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
): Promise<SolidSolveResult> {
  return onlyResult(
    await solveSolidCasesInRust(
      fem,
      model,
      oneCase(model),
      elementOrder,
      method,
      vid,
      refVid,
      iterationLimit,
      askToContinue,
      log,
    ),
  );
}

export interface SolidSolveResult {
  displacements: Float64Array;
  vonMises: Float64Array;
  stress: ElementStress;
  reactions: ReactionSummary | null;
  contact: ContactResult | null;
  // Of the one linear solve; absent where there were several.
  convergence?: Convergence;
}

// The solve under every load case. A contact or large-deformation solve has a
// system of its own in each case, on the one assembled model; a linear solve
// shares its system.
export async function solveSolidCasesInRust(
  fem: SolidFemModule,
  model: Omit<AmgSolidModel, "loads" | "surfaceLoads">,
  cases: SolveCases<ModelLoads>,
  elementOrder: number,
  method: SolverMethod,
  vid: VertexIndexer,
  refVid: VertexIndexer,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
): Promise<SolidSolveResult[]> {
  const reason = amgUnavailableReason({
    elements: model.elements,
    properties: model.properties,
    elementOrder,
    couplingCount: 0,
  });
  if (reason !== null)
    throw new Error(`The Rust solver cannot solve this model: ${reason}.`);

  const { elastic, tetCount, hexCount } = createRustSolidModel(
    fem,
    model,
    elementOrder,
    vid,
  );
  try {
    if (elastic.vertexCount !== model.nodes.length)
      throw new Error(
        `The AMG solver received ${elastic.vertexCount} vertices for ${model.nodes.length} nodes`,
      );
    const started = performance.now();
    const largeDeformation = model.largeDeformation ?? null;
    if (largeDeformation !== null) {
      const unsupported = [
        ...(model.generalContact ? ["contact between all bodies"] : []),
        ...((model.constraintTies?.ties ?? []).length > 0
          ? ["constraint ties"]
          : []),
        ...(model.temperature ? ["a temperature change"] : []),
      ];
      if (unsupported.length > 0)
        throw new Error(
          `The large-deformation solve does not take ${unsupported.join(", ")}.`,
        );
      // The Newton solve assembles its own tangent each iteration.
      const contactCount = (model.contacts ?? []).length;
      const contactNote =
        contactCount > 0
          ? `, ${contactCount} contact pair(s) on the deformed geometry, each correction solved by GMRES`
          : "";
      log(
        `${METHOD_LABEL[method]} large-deformation solve: ${model.nodes.length} nodes, ${describeSolidElements(tetCount, hexCount)} (order ${elementOrder}), ` +
          `${elastic.dofCount} unknowns, ${largeDeformationLawNames(bodyLaws(model))} over ${largeDeformation.increments} load increments${contactNote}`,
      );
    } else {
      const nonzeros = elastic.assemble();
      log(
        `${METHOD_LABEL[method]} solve: ${model.nodes.length} nodes, ${describeSolidElements(tetCount, hexCount)} (order ${elementOrder}), ` +
          `${elastic.dofCount} unknowns, ${nonzeros} stiffness entries assembled`,
      );
    }
    const transitions = transitionNote(elastic);
    if (transitions !== null) log(transitions);
    const { fixedDofs, fixedValues } = rustSolidSupports(
      model.constraints,
      refVid,
    );
    // What loads the model in every case.
    const shared: Float64Array[] = [];
    // A temperature change adds its thermal load to the forces.
    const thermal = model.temperature
      ? thermalInputs(
          fem.evaluateFieldExpression,
          model.temperature,
          [
            ...model.elements.filter((e) => e.type === "CTETRA"),
            ...model.elements.filter((e) => e.type === "CHEXA"),
          ],
          model.materials,
          model.properties,
          elastic.nodeCoordinates,
        )
      : null;
    if (thermal) {
      shared.push(elastic.thermalLoad(thermal.alpha, thermal.deltaT));
      log(
        `Temperature change ${model.temperature?.formula} °C applied as a thermal load`,
      );
    }
    if (model.acceleration) {
      shared.push(
        bodyForces(
          elastic,
          elementDensities(
            [
              ...model.elements.filter((e) => e.type === "CTETRA"),
              ...model.elements.filter((e) => e.type === "CHEXA"),
            ],
            model.materials,
            model.properties,
          ),
          model.acceleration,
        ),
      );
      log("Weight and inertia applied to every element");
    }
    const forcesOf = (loads: ModelLoads) => {
      const forces = rustSolidForces(elastic, loads, refVid);
      for (const each of shared)
        for (let i = 0; i < forces.length; i++) forces[i] += each[i];
      return forces;
    };
    const supports = supportOwners(
      model.constraints,
      elastic.vertexCount,
      (nodeId) => refVid(nodeId, "support reaction"),
    );

    const constraintTies = model.constraintTies;
    // One triple per node: the vertices first, then any edge nodes.
    const readSolution = (solution: ElasticSolution, forces: Float64Array) => {
      const nodal = solution.displacements;
      return {
        displacements: nodal.slice(0, 3 * elastic.vertexCount),
        vonMises: elastic.vonMises(nodal),
        stress: uniformStress(
          thermal
            ? elastic.stressTensorsThermal(nodal, thermal.alpha, thermal.deltaT)
            : elastic.stressTensors(nodal),
        ),
        reactions: readReactions(elastic, solution, forces, supports),
      };
    };
    if (largeDeformation !== null) {
      // One law per material, in the order createRustSolidModel numbers
      // them; only the large-deformation solve reads them.
      elastic.setMaterialLaws(model.materials.map((material) => material.law));
      return await eachCase(
        cases,
        (loads, start) => {
          const forces = forcesOf(loads);
          return solveLargeDeformation(
            fem,
            elastic,
            { fixedDofs, fixedValues, forces },
            { increments: largeDeformation.increments, method },
            { contacts: model.contacts ?? [], model, refVid },
            cgBudget(iterationLimit),
            start,
            log,
            (solution) => {
              const nodal = solution.displacements;
              return {
                displacements: nodal.slice(0, 3 * elastic.vertexCount),
                vonMises: elastic.cauchyVonMises(nodal),
                stress: uniformStress(elastic.cauchyStressTensors(nodal)),
                reactions: readReactions(elastic, solution, forces, supports),
              };
            },
          );
        },
        started,
      );
    }
    const contacts = model.contacts ?? [];
    const general = model.generalContact ?? null;
    if (contacts.length > 0 || general !== null)
      return await eachCase(
        cases,
        (loads, start) => {
          const forces = forcesOf(loads);
          return solveWithContact(
            fem,
            elastic,
            model,
            { contacts, general },
            refVid,
            { fixedDofs, fixedValues, forces },
            method,
            cgBudget(iterationLimit),
            start,
            log,
            (solution) => readSolution(solution, forces),
          );
        },
        started,
      );
    const start =
      constraintTies === undefined || constraintTies.ties.length === 0
        ? (forces: Float64Array, options: SolveOptions) =>
            elastic.startSolve(fixedDofs, fixedValues, forces, options)
        : (forces: Float64Array, options: SolveOptions) => {
            const ties = rustTies(fem, constraintTies, refVid);
            try {
              const run = elastic.startTiedSolve(
                ties,
                fixedDofs,
                fixedValues,
                forces,
                options,
              );
              const prescribedNote =
                run.tiePrescribed > 0
                  ? `, ${run.tiePrescribed} tied DOF(s) also fixed or prescribed — the support applies there`
                  : "";
              log(
                `Tie constraints: ${run.tiedNodes} tied node(s), ${run.tieEliminated} DOF(s) eliminated${prescribedNote}`,
              );
              return run;
            } finally {
              release(ties);
            }
          };
    return await runRustSolve(
      fem,
      method,
      cases,
      forcesOf,
      cgBudget(iterationLimit),
      start,
      started,
      askToContinue,
      log,
      (solution, forces) => ({
        ...readSolution(solution, forces),
        contact: null,
        convergence: {
          iterations: solution.iterations,
          relativeResidual: solution.relativeResidual,
          tolerance: RELATIVE_TOLERANCE,
        },
      }),
    );
  } finally {
    release(elastic);
  }
}

// The model's constraint ties for the Rust solve (rustTieTables).
function rustTies(
  fem: SolidFemModule,
  constraintTies: ConstraintTies,
  refVid: VertexIndexer,
): Ties {
  const tables = rustTieTables(constraintTies, refVid);
  const masterFaces = new fem.MasterFaces(
    tables.masterFaceSizes,
    tables.masterFaceCorners,
    tables.masterFaceInterfaces,
  );
  try {
    return new fem.Ties(
      tables.slaves,
      tables.offsets,
      tables.masters,
      tables.weights,
      tables.interfaces,
      masterFaces,
    );
  } finally {
    release(masterFaces);
  }
}

// The contact solve of an assembled solid model (see solveSolidInRust): the
// constraint ties, if any, eliminated with it; each correction solved by CG
// with `method` to the solid solve's tolerance.
async function solveWithContact<T>(
  fem: SolidFemModule,
  elastic: ElasticModel,
  model: Omit<AmgSolidModel, "loads" | "surfaceLoads">,
  {
    contacts,
    general,
  }: { contacts: ContactDefinition[]; general: GeneralContactSetting | null },
  refVid: VertexIndexer,
  conditions: {
    fixedDofs: Uint32Array;
    fixedValues: Float64Array;
    forces: Float64Array;
  },
  method: SolverMethod,
  budget: number,
  started: number,
  log: (line: string) => void,
  read: (solution: ElasticSolution) => T,
): Promise<T & { contact: ContactResult }> {
  const ties = rustTies(
    fem,
    // eslint-disable-next-line kofem/no-silent-fallback -- optional by design: a contact model without constraint ties eliminates none
    model.constraintTies ?? { ties: [], masterFaces: [] },
    refVid,
  );
  const pairs = contactPairs(fem, contacts, refVid);
  const options = new fem.SolveOptions(
    RELATIVE_TOLERANCE,
    budget,
    method,
    "residual",
  );
  const finite = contacts.filter((contact) => contact.finiteSliding).length;
  log(
    (general === null
      ? `${METHOD_LABEL[method]} contact solve: ${contacts.length} contact pair(s), each touching node found by the active set`
      : `${METHOD_LABEL[method]} contact solve with contact between all bodies: ${contacts.length} picked contact pair(s), the rest found from the surfaces`) +
      (finite > 0
        ? `, ${finite} paired anew on the displaced surfaces (finite sliding)`
        : "") +
      (general?.finiteSliding === true
        ? ", the pairs found paired anew on the displaced surfaces (finite sliding)"
        : ""),
  );
  try {
    const solution = await runContactSolve(
      elastic,
      pairs,
      ties,
      conditions.fixedDofs,
      conditions.fixedValues,
      conditions.forces,
      options,
      Uint8Array.from(contacts, (contact) => (contact.finiteSliding ? 1 : 0)),
      // The solve takes this over and frees it.
      general === null
        ? null
        : new fem.GeneralContactOptions(general.limit, general.finiteSliding),
      log,
    ).catch(refuseUnheld(model));
    try {
      const contact = readContact(solution, model.nodes);
      const elasticSolution = solution.elastic;
      try {
        const result = read(elasticSolution);
        const touching = contact.closed.reduce(
          (sum, closed) => sum + closed,
          0,
        );
        const seconds = (performance.now() - started) / 1000;
        log(
          `Contact converged: ${contact.iterations} active-set iterations, ${elasticSolution.iterations} CG iterations, ` +
            `${touching} of ${contact.nodeIds.length} contact conditions touching, contact force ${contact.force.toExponential(3)}, ${seconds.toFixed(2)} s`,
        );
        if (solution.heldNodes > 0)
          log(
            `${solution.heldNodes} slave node(s) held by a support along their normal — the support applies there`,
          );
        if (solution.grownFaces > 0)
          log(
            `Contact grew over ${solution.grownFaces} face(s) where the bodies overlapped outside the picked surfaces`,
          );
        if (solution.sharedNodes > 0)
          log(
            `${solution.sharedNodes} node(s) on an edge two contacts share — each keeps one contact role there`,
          );
        if (contact.general !== null)
          for (const line of generalContactLog(contact.general, model))
            log(line);
        return { ...result, contact };
      } finally {
        release(elasticSolution);
      }
    } finally {
      release(solution);
    }
  } finally {
    release(options);
    release(pairs);
    release(ties);
  }
}

// What contact between all bodies found, for the solve log, in numbers: the
// panel words it (GeneralContactSummary).
function generalContactLog(
  general: GeneralContactReport,
  model: Pick<AmgSolidModel, "elements" | "properties">,
): string[] {
  const body = (nodeId: number) =>
    bodyOfNode(nodeId, model.elements, model.properties);
  const mm = (value: number) => `${value.toPrecision(3)} mm`;
  return [
    `Contact between all bodies: limit ${mm(general.limit)}, ${general.candidatePairs} candidate pairs, ` +
      `${general.touchingInterfaces} of ${general.interfaces} interfaces touching, ${general.rounds} rounds after a solve, ` +
      `${general.leftOut} pairs left out`,
    ...general.overlaps.map(({ nodeIds: [first, second], depth }) => {
      const [low, high] = [body(first), body(second)].sort((a, b) => a - b);
      return `Overlap before loading: Body ${low} / Body ${high}, ${mm(depth)}`;
    }),
    ...general.narrowGaps.map(
      ({ point, width, elementSize }) =>
        `Narrow gap: ${mm(width)} at (${point.map((value) => value.toPrecision(4)).join(", ")}), elements ${mm(elementSize)}`,
    ),
  ];
}

// A ContactUnheldError or ContactTravelError as the refusal the app words for
// it, naming the body of `model` and the motion its load drives it in or how
// far it would move; any other error with its contacts named as the user
// names them.
function refuseUnheld(
  model: Pick<AmgSolidModel, "nodes" | "elements" | "properties" | "contacts">,
): (err: unknown) => never {
  return (err) => {
    if (err instanceof ContactTravelError)
      throw new Error(
        contactTravelMessage(
          {
            nodeId: model.nodes[err.vertex].id,
            travel: err.travel,
            size: err.size,
          },
          model.elements,
          model.properties,
        ),
        { cause: err },
      );
    if (!(err instanceof ContactUnheldError)) {
      const refusal = contactPairRefusal(
        err,
        (model.contacts ?? []).map((contact) => contact.name),
      );
      if (refusal === null) throw err;
      throw new Error(refusal, { cause: err });
    }
    throw new Error(
      contactUnheldMessage(
        {
          nodeId: model.nodes[err.vertex].id,
          direction: err.direction,
          turns: err.turns,
          stabilised: err.stabilised,
        },
        model.elements,
        model.properties,
      ),
      { cause: err },
    );
  };
}

// The large-deformation solve of a solid model (see solveSolidInRust): each
// Newton correction solved with `method` to the solid solve's tolerance,
// which also bounds the out-of-balance force — by CG, or with contacts by
// GMRES, the mortar integrals taken on the deformed geometry.
async function solveLargeDeformation<T>(
  fem: SolidFemModule,
  elastic: ElasticModel,
  conditions: {
    fixedDofs: Uint32Array;
    fixedValues: Float64Array;
    forces: Float64Array;
  },
  { increments, method }: { increments: number; method: SolverMethod },
  {
    contacts,
    model,
    refVid,
  }: {
    contacts: readonly ContactDefinition[];
    model: Pick<
      AmgSolidModel,
      "nodes" | "elements" | "properties" | "contacts"
    >;
    refVid: VertexIndexer;
  },
  budget: number,
  started: number,
  log: (line: string) => void,
  read: (solution: ElasticSolution) => T,
): Promise<T & { contact: ContactResult | null }> {
  const options = new fem.SolveOptions(
    RELATIVE_TOLERANCE,
    budget,
    method,
    "residual",
  );
  const pairs =
    contacts.length > 0 ? contactPairs(fem, contacts, refVid) : null;
  try {
    const solution = await runLargeDeformationSolve(
      elastic,
      conditions.fixedDofs,
      conditions.fixedValues,
      conditions.forces,
      options,
      increments,
      pairs,
      log,
    ).catch(refuseUnheld(model));
    try {
      const contactSolution = solution.contact;
      const contact =
        contactSolution === undefined
          ? null
          : (() => {
              try {
                return readContact(contactSolution, model.nodes);
              } finally {
                release(contactSolution);
              }
            })();
      const elasticSolution = solution.elastic;
      try {
        const result = read(elasticSolution);
        const seconds = (performance.now() - started) / 1000;
        const solver = contact === null ? "CG" : "GMRES";
        log(
          `Large deformation converged: ${increments} load increments, ${solution.iterations} Newton iterations, ` +
            `${elasticSolution.iterations} ${solver} iterations, each increment checked stable, ${seconds.toFixed(2)} s`,
        );
        if (solution.roundingFloorSolves > 0)
          log(
            `${solution.roundingFloorSolves} contact correction(s) solved only to the rounding floor, ` +
              `relative residual up to ${solution.roundingFloorResidual.toExponential(2)} (GMRES tolerance not reached)`,
          );
        if (contact !== null) {
          const touching = contact.closed.reduce(
            (sum, closed) => sum + closed,
            0,
          );
          log(
            `Contact on the deformed geometry: ${touching} of ${contact.nodeIds.length} slave nodes touching, contact force ${contact.force.toExponential(3)}`,
          );
          const held = contact.stabilisation;
          if (held !== null)
            log(
              `Stabilising springs carry ${(100 * held.share).toPrecision(2)} % of the load of body ${bodyOfNode(held.nodeId, model.elements, model.properties)}, ` +
                `the most of any body only contact holds (at most ${100 * held.limit} % allowed)`,
            );
        }
        return { ...result, contact };
      } finally {
        release(elasticSolution);
      }
    } finally {
      release(solution);
    }
  } finally {
    release(options);
    if (pairs !== null) release(pairs);
  }
}

// The law of each body's material, for the solve log.
function bodyLaws(
  model: Pick<AmgSolidModel, "materials" | "properties">,
): MaterialLaw[] {
  return model.properties.map((property) => {
    const material = model.materials.find(
      (candidate) => candidate.id === property.materialId,
    );
    if (!material)
      throw new Error(
        `solve: body ${property.id} is assigned material id ${property.materialId}, which does not exist`,
      );
    return material.law;
  });
}

// The solid model of tetrahedra and hexahedra (tets first, then hexes) as a
// Rust ElasticModel with elements of `elementOrder`. `vid` indexes element
// connectivity. The caller frees the model.
export function createRustSolidModel(
  fem: Pick<FemModule, "ElasticModel">,
  model: Pick<AmgSolidModel, "nodes" | "elements" | "materials" | "properties">,
  elementOrder: number,
  vid: VertexIndexer,
): { elastic: ElasticModel; tetCount: number; hexCount: number } {
  const tetElements = model.elements.filter((e) => e.type === "CTETRA");
  const hexElements = model.elements.filter((e) => e.type === "CHEXA");
  const mesh = packSolveMesh(model.nodes, tetElements, hexElements, vid);
  const { materials, attributes } = resolveMaterials(
    [...tetElements, ...hexElements],
    model.materials,
    model.properties,
  );
  // resolveMaterials numbers materials from 1 (the mesh.attributes contract);
  // the Rust module indexes them from 0.
  const materialOfElement = Uint32Array.from(attributes, (index) => index - 1);
  const elastic = new fem.ElasticModel(
    mesh.vertices,
    Uint32Array.from(mesh.tetrahedra),
    Uint32Array.from(mesh.hexahedra),
    materialOfElement,
    Float64Array.from(
      materials.flatMap((material) => [
        material.young_modulus,
        material.poisson_ratio,
      ]),
    ),
    elementOrder,
  );
  return {
    elastic,
    tetCount: tetElements.length,
    hexCount: hexElements.length,
  };
}

export function transitionNote(
  elastic: Pick<ElasticModel, "transitionElements">,
): string | null {
  const count = elastic.transitionElements;
  return count === 0
    ? null
    : `${count} hexahedra joined to tetrahedra by transition elements`;
}

// The element kinds a model has, e.g. "24 tetrahedra and 4 hexahedra".
export function describeSolidElements(
  tetCount: number,
  hexCount: number,
): string {
  return [[tetCount, "tetrahedra"] as const, [hexCount, "hexahedra"] as const]
    .filter(([count]) => count !== 0)
    .map(([count, kind]) => `${count} ${kind}`)
    .join(" and ");
}

// The supports (3·vertex + component, with their prescribed values) and the
// nodal forces of a solid model.
export function rustSolidBoundaryConditions(
  elastic: ElasticModel,
  model: Pick<AmgSolidModel, "constraints" | "loads" | "surfaceLoads">,
  refVid: VertexIndexer,
): {
  fixedDofs: Uint32Array;
  fixedValues: Float64Array;
  forces: Float64Array;
} {
  return {
    ...rustSolidSupports(model.constraints, refVid),
    forces: rustSolidForces(elastic, model, refVid),
  };
}

// `refVid` resolves constraint, load and surface-face node references.
function rustSolidSupports(
  constraints: Constraint[],
  refVid: VertexIndexer,
): { fixedDofs: Uint32Array; fixedValues: Float64Array } {
  const { fixed_vertices, fixed_dofs, prescribed_dofs } = groupDirichlet(
    constraints,
    refVid,
  );
  const fixedDofList: number[] = [];
  const fixedValueList: number[] = [];
  for (const vertex of fixed_vertices)
    for (let component = 0; component < 3; component++) {
      fixedDofList.push(3 * vertex + component);
      fixedValueList.push(0);
    }
  for (const { vertex, dofs } of fixed_dofs)
    for (const component of dofs) {
      fixedDofList.push(3 * vertex + component);
      fixedValueList.push(0);
    }
  for (const { vertex, dof, value } of prescribed_dofs) {
    fixedDofList.push(3 * vertex + dof);
    fixedValueList.push(value);
  }
  return {
    fixedDofs: Uint32Array.from(fixedDofList),
    fixedValues: Float64Array.from(fixedValueList),
  };
}

// The nodal forces of a load case (3 per node of `elastic`): point loads, and
// surface loads integrated by the Rust module.
function rustSolidForces(
  elastic: ElasticModel,
  { loads, surfaceLoads }: ModelLoads,
  refVid: VertexIndexer,
): Float64Array {
  const forces = new Float64Array(elastic.dofCount);
  for (const { vertex, force } of groupPointLoads(loads, refVid))
    for (let component = 0; component < 3; component++)
      forces[3 * vertex + component] += force[component];
  addSurfaceLoads(
    elastic,
    forces,
    surfaceLoadsToVertices(surfaceLoads, refVid),
  );
  return forces;
}

// What the Rust coupled solve reads: the coupled assembler's inputs
// (CoupledEngineInputs, from buildCoupledEngineInputs) without the shell
// fields.
export interface AmgCoupledInputs extends AmgCoupledLoads {
  mesh: {
    vertices: Float64Array;
    tets: Int32Array;
    triangles: Int32Array;
    attributes: Int32Array;
  };
  coupling: EngineCoupling;
  // One material per 1-based `mesh.attributes` value.
  solidMaterials: { young_modulus: number; poisson_ratio: number }[];
  // The bodies' weight and inertia, with the density of every tet.
  bodyLoad?: { densities: Float64Array; acceleration: BodyAcceleration } | null;
}

// What loads it in one load case.
export interface AmgCoupledLoads {
  bcs: EngineCoupledBcs;
  // The loads split for an order-2 solve: point loads (6·pool+dof) and
  // surface loads over pool-index faces, which Rust integrates itself.
  pointLoads: Pick<EngineCoupledBcs, "load_dofs" | "load_vals">;
  poolSurfaceLoads: SurfaceLoad[];
}

// Solve an all-solid model with surface-to-point couplings in Rust, with
// elements of `elementOrder` (1 linear, 2 quadratic) and CG preconditioned by
// `method`. Returns the same fields: three translations per pool node and one
// von Mises stress per tet (no shell facets).
//
// At order 1 the forces are the coupled inputs' nodal loads, surface loads
// lumped onto the corners. At order 2 a surface load must reach the edge nodes,
// so Rust integrates it over the 6-node faces, as the solid solve does; the
// couplings and supports name vertices, and the Rust module
// (crates/kofem-fem/src/coupled_static.rs) extends kinematic couplings and
// supports to the edge nodes; a distributing coupling keeps its corner nodes,
// as at order 1.
export async function solveCoupledSolidInRust(
  fem: CoupledFemModule,
  input: AmgCoupledInputs,
  elementOrder: number,
  method: SolverMethod,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
  supports?: SupportOwners,
): Promise<CoupledSolidResult> {
  return onlyResult(
    await solveCoupledSolidCasesInRust(
      fem,
      input,
      oneCase(input),
      elementOrder,
      method,
      iterationLimit,
      askToContinue,
      log,
      supports,
    ),
  );
}

export interface CoupledSolidResult {
  displacements: Float64Array;
  von_mises_tets: Float64Array;
  von_mises_tris: Float64Array;
  stress_tets: Float64Array;
  stress_tris: ElementStress;
  reactions: ReactionSummary | null;
}

// The solve under every load case; the supports are those of `input`.
export async function solveCoupledSolidCasesInRust(
  fem: CoupledFemModule,
  input: AmgCoupledInputs,
  cases: SolveCases<AmgCoupledLoads>,
  elementOrder: number,
  method: SolverMethod,
  iterationLimit: number | undefined,
  askToContinue: ContinuationPrompt,
  log: (line: string) => void,
  // Which support holds each pool DOF; callers that report no reactions (the
  // stored-reference tests) leave it out.
  supports?: SupportOwners,
): Promise<CoupledSolidResult[]> {
  const { mesh, coupling, bcs, solidMaterials } = input;
  if (mesh.triangles.length > 0)
    throw new Error(
      "The Rust solver cannot solve this model: it does not support shell elements.",
    );
  if (elementOrder !== 1 && elementOrder !== 2)
    throw new Error(
      `The Rust solver cannot solve this model: element order ${elementOrder} is not 1 or 2.`,
    );
  const elastic = new fem.ElasticModel(
    mesh.vertices,
    Uint32Array.from(mesh.tets),
    new Uint32Array(0),
    // The coupled assembler numbers materials from 1; Rust from 0.
    Uint32Array.from(mesh.attributes, (attribute) => attribute - 1),
    Float64Array.from(
      solidMaterials.flatMap((material) => [
        material.young_modulus,
        material.poisson_ratio,
      ]),
    ),
    elementOrder,
  );
  try {
    const started = performance.now();
    const nonzeros = elastic.assemble();
    const pointCount = elastic.vertexCount;
    // Vertices, then (order 2) one node per edge.
    const nodeCount = elastic.dofCount / 3;
    log(
      `${METHOD_LABEL[method]} solve: ${pointCount} nodes, ${mesh.tets.length / 4} tetrahedra ` +
        `(order ${elementOrder}), ${coupling.ref.length} couplings, ` +
        `${nonzeros} stiffness entries assembled`,
    );
    const couplings = new fem.Couplings(
      Uint32Array.from(coupling.ref),
      Uint32Array.from(coupling.offsets),
      Uint32Array.from(coupling.solid),
      Int32Array.from(coupling.mpc),
      Uint32Array.from(coupling.dof_mask),
      // Weights are optional in the coupling set; empty means equal weights.
      coupling.weights ?? new Float64Array(0),
      coupling.relaxation,
    );
    try {
      const perVertex = couplings.dofsPerVertex;
      const fixedDofs = Uint32Array.from([
        ...bcs.fixed_dofs,
        ...bcs.prescribed_dofs,
      ]);
      const fixedValues = Float64Array.from([
        ...Array.from(bcs.fixed_dofs, () => 0),
        ...bcs.prescribed_vals,
      ]);
      const addTranslations = (
        forces: Float64Array,
        translations: Float64Array,
      ) => {
        for (let node = 0; node < nodeCount; node++)
          for (let component = 0; component < 3; component++)
            forces[perVertex * node + component] +=
              translations[3 * node + component];
      };
      let weight: Float64Array | null = null;
      if (input.bodyLoad) {
        const { densities, acceleration } = input.bodyLoad;
        weight = bodyForces(elastic, densities, acceleration);
        log("Weight and inertia applied to every element");
      }
      const forcesOf = (loads: AmgCoupledLoads) => {
        const forces = new Float64Array(perVertex * nodeCount);
        const { load_dofs, load_vals } =
          elementOrder === 1 ? loads.bcs : loads.pointLoads;
        load_dofs.forEach((dof, index) => {
          if (dof < 0 || dof >= perVertex * pointCount)
            throw new Error(
              `Load DOF ${dof} is out of range (the model has ${perVertex * pointCount})`,
            );
          forces[dof] += load_vals[index];
        });
        if (elementOrder === 2) {
          const translations = new Float64Array(elastic.dofCount);
          addSurfaceLoads(elastic, translations, loads.poolSurfaceLoads);
          addTranslations(forces, translations);
        }
        if (weight !== null) addTranslations(forces, weight);
        return forces;
      };
      return await runRustSolve(
        fem,
        method,
        cases,
        forcesOf,
        cgBudget(iterationLimit),
        (forces, options) =>
          elastic.startCoupledSolve(
            couplings,
            fixedDofs,
            fixedValues,
            forces,
            options,
          ),
        started,
        askToContinue,
        log,
        (solution, forces) => {
          // One triple per node: the pool vertices first, then any edge nodes.
          const nodal = solution.displacements;
          return {
            displacements: nodal.slice(0, 3 * pointCount),
            von_mises_tets: elastic.vonMises(nodal),
            von_mises_tris: new Float64Array(0),
            stress_tets: elastic.stressTensors(nodal),
            stress_tris: uniformStress(new Float64Array(0)),
            reactions:
              supports === undefined
                ? null
                : readReactions(elastic, solution, forces, supports),
          };
        },
      );
    } finally {
      release(couplings);
    }
  } finally {
    release(elastic);
  }
}

// Set up the system with `start`, preconditioned by `method`, solve every case
// on it and read the results with `read`.
async function runRustSolve<L, T>(
  fem: FemModule,
  method: SolverMethod,
  cases: SolveCases<L>,
  forces: (loads: L) => Float64Array,
  budget: number,
  start: (forces: Float64Array, options: SolveOptions) => SolveRun,
  started: number,
  askToContinue: ContinuationPrompt,
  log: StageLog,
  read: (solution: ElasticSolution, forces: Float64Array) => T,
): Promise<T[]> {
  return await solveOnSharedSystem({
    cases,
    forces,
    start: (first) => {
      const options = new fem.SolveOptions(
        RELATIVE_TOLERANCE,
        budget,
        method,
        "residual",
      );
      // The hierarchy is built in one call; on large models that takes
      // seconds, so say what is happening before it starts.
      if (method === "amg") {
        log("Building the AMG preconditioner…");
        reportStage(log, { stage: "preconditioner" });
      }
      let run: SolveRun;
      try {
        run = start(first, options);
      } finally {
        release(options);
      }
      if (method === "amg")
        log(
          `AMG preconditioner ready: multigrid levels [${Array.from(run.levelSizes).join(", ")}] unknowns`,
        );
      return run;
    },
    cg: {
      initialBudget: budget,
      logEvery: LOG_EVERY,
      tag: `[${method}]`,
      started,
    },
    askToContinue,
    log,
    converged: ({ iterations, relativeResidual }, seconds) =>
      `${METHOD_LABEL[method]} CG converged: ${iterations} iterations, force residual ` +
      `${relativeResidual.toExponential(2)}, ${seconds.toFixed(2)} s`,
    read,
  });
}

// Add the work-equivalent nodal forces of `surfaceLoads` (faces as vertex
// indices) to `forces` (3 per node). Rust refuses a load with a face off the
// boundary, which would put the total on a smaller area (KOF-411);
// surfaceLoadRefusal names it before the solve gets here.
function addSurfaceLoads(
  elastic: ElasticModel,
  forces: Float64Array,
  surfaceLoads: SurfaceLoad[],
): void {
  surfaceLoads.forEach((surfaceLoad, index) => {
    // Tet faces are triangles, hex faces quadrilaterals.
    const triangles: number[] = [];
    const quadrilaterals: number[] = [];
    surfaceLoad.faces.forEach((face, faceIndex) => {
      if (face.length === 3) triangles.push(...face);
      else if (face.length === 4) quadrilaterals.push(...face);
      else
        throw new Error(
          `Surface load ${index}: face ${faceIndex} has ${face.length} nodes — ` +
            "a solid mesh has triangular (tetrahedron) and quadrilateral " +
            "(hexahedron) faces only",
        );
    });
    elastic.addSurfaceLoad(
      forces,
      index,
      Uint32Array.from(triangles),
      Uint32Array.from(quadrilaterals),
      surfaceLoad.type,
      surfaceLoadValues(surfaceLoad, index),
    );
  });
}
