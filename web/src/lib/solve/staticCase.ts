// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The static case of the open model: whether it can be solved, and its solve.
// The Solve panel (hooks/useSolver) and the command line (headless/main) both
// go through here, so what one refuses the other refuses too.

import type { NodeCountReading } from "../../hooks/useMeshStatistics";
import { tr } from "../../i18n/useLocale";
import { loadCaseMessages } from "../../i18n/messages/loadCases";
import { solveMessages } from "../../i18n/messages/solve";
import {
  meshStaleMessage,
  unconfirmedMaterialBodies,
  unconfirmedMaterialMessage,
} from "../../store/geometrySlice";
import type { SolverResult, SolveRun } from "../../store/resultsSlice";
import type { SolveModel } from "../../workers/solverTypes";
import { sendToWorker } from "../../workers/sharedWorker";
import {
  loadCounts,
  loadsSummary,
  materialCheckLabel,
  meshCheckLabel,
} from "../modelDisplay";
import { loadFemModule } from "../femModule";
import type { LoadCase } from "../loadCases";
import { volumeMeshOf2DRefusal } from "../planeModel";
import type { Check } from "../preflight";
import { WorkerResetError } from "../workerError";
import { modelAmgReason, solverChoice } from "./amg";
import {
  beamPlateFindings,
  beamPlateWarning,
  type BeamPlateInput,
} from "./beamPlate";
import {
  incompressibleFindings,
  incompressibleMessage,
} from "./incompressible";
import { largeDeformationSetting } from "./largeDeformation";
import { prescribedValueOf } from "./messageDefaults";
import { planeSolveModel, type SolveSource } from "./payload";
import type { PlaneReading } from "./planePayload";
import type { PlaneSolveInput } from "./planeRust";
import { routeOrRefusal } from "./route";
import {
  thinWallRemedies,
  thinWallWarnings,
  type ThinWallCheck,
  type ThinWallFinding,
  type ThinWallWarning,
} from "./thinWall";

/** The worker's rigid-body check: pending while it waits for the worker
 *  (KOF-630), then the solve's refusal for a loose body, or null. */
export type RigidBodyCheck =
  | { status: "pending" }
  | { status: "done"; unheld: string | null }
  | { status: "failed"; reason: string };
export const NOTHING_LOOSE: RigidBodyCheck = { status: "done", unheld: null };

export const NO_THIN_WALLS: ThinWallCheck = { status: "done", findings: [] };

// The model the route takes. Only with a mesh: before one there is no model.
function solveModelOf(
  model: SolveSource,
  plane: PlaneReading,
): SolveModel | null {
  const { materials, properties, temperature, acceleration, tieGroups } = model;
  const shared = {
    materials,
    properties,
    temperature,
    acceleration,
    tieGroups,
    couplings: model.couplingGroups,
    contacts: model.contactGroups,
    generalContact: model.generalContact,
    largeDeformation: largeDeformationSetting(
      model.largeDeformation,
      model.loadIncrements,
    ),
  };
  if (model.planeMesh !== null)
    return plane.input === null ? null : planeSolveModel(plane.input, shared);
  if (model.nodes.length === 0) return null;
  return {
    kind: "volume",
    nodes: model.nodes,
    elements: model.elements,
    constraints: model.constraints,
    loads: model.loads,
    surfaceLoads: model.surfaceLoads,
    elementOrder: model.elementOrder,
    ...shared,
  };
}

/** The model, the route its solve takes and the solver it uses, or why no path
 *  takes it: the worker refuses it with the same words (KOF-353). */
export function staticRoute(model: SolveSource, plane: PlaneReading) {
  const solveModel = solveModelOf(model, plane);
  const { route, routeRefusal } = routeOrRefusal(solveModel);
  // A body made 2D after a volume mesh is solved only once it has its 2D mesh.
  const volumeMeshOf2D =
    model.planeMesh === null && model.nodes.length > 0
      ? volumeMeshOf2DRefusal(model.properties)
      : null;
  // The solver choice for the routed model (KOF-561); none without a route.
  const choice =
    route === null || solveModel === null
      ? null
      : solverChoice(
          model.solverMethod,
          route,
          modelAmgReason(solveModel),
          model.elements,
        );
  return {
    solveModel,
    route,
    choice,
    refusal: plane.refusal ?? volumeMeshOf2D ?? routeRefusal,
  };
}

/** What the rigid-body check (KOF-388) is asked about, or null when there is
 *  nothing to check. Loads hold nothing, so they are left out. */
export function rigidBodyModel(
  model: Pick<
    SolveSource,
    | "nodes"
    | "elements"
    | "materials"
    | "properties"
    | "constraints"
    | "elementOrder"
    | "tieGroups"
    | "couplingGroups"
    | "contactGroups"
    | "generalContact"
    | "surfaceTriangles"
    | "surfaceFaceIds"
  >,
  plane: PlaneSolveInput | null,
  refusal: string | null,
): SolveModel | null {
  const { nodes, constraints, materials, properties } = model;
  if (nodes.length === 0 || constraints.length === 0 || refusal !== null)
    return null;
  // A 2D model is checked on its plane: 2 translations and 1 rotation.
  if (plane) return planeSolveModel(plane, { materials, properties });
  return {
    kind: "volume",
    nodes,
    elements: model.elements,
    materials,
    properties,
    constraints,
    loads: [],
    surfaceLoads: [],
    elementOrder: model.elementOrder,
    tieGroups: model.tieGroups,
    couplings: model.couplingGroups,
    contacts: model.contactGroups,
    generalContact: model.generalContact,
    // A body marked Shell is checked on its idealisation, found from these.
    surfaceTriangles: model.surfaceTriangles,
    surfaceFaceIds: model.surfaceFaceIds,
  };
}

// A check of the open model. A cancelled run ends the worker and every request
// in it (resetWorker): the check did not fail, so it is asked again in the
// fresh worker while its answer is still `wanted`.
async function sendCheck<T>(
  type: string,
  payload: unknown,
  wanted: () => boolean,
): Promise<T> {
  for (;;) {
    try {
      return await sendToWorker<T>(type, payload, "solve");
    } catch (err) {
      if (!(err instanceof WorkerResetError) || !wanted()) throw err;
    }
  }
}

export async function checkRigidBody(
  checked: SolveModel,
  wanted: () => boolean,
): Promise<RigidBodyCheck> {
  try {
    const { message } = await sendCheck<{ message: string | null }>(
      "rigid_body_check",
      checked,
      wanted,
    );
    return { status: "done", unheld: message };
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    if (wanted()) console.error("[rigid-body check] failed:", err.message);
    return { status: "failed", reason: err.message };
  }
}

function materialRow({ materials, properties }: SolveSource): Check {
  const text = tr(solveMessages);
  if (materials.length === 0) return { ok: false, label: text.noMaterial };
  // A body left pointing at a deleted material would fail in the solver with
  // the same message.
  if (!properties.every((p) => materials.some((m) => m.id === p.materialId)))
    return { ok: false, label: text.deletedMaterial };
  // A body the mesh added was offered a material nobody chose (KOF-413).
  const unconfirmed = unconfirmedMaterialMessage(
    unconfirmedMaterialBodies(properties),
  );
  if (unconfirmed !== null) return { ok: false, label: unconfirmed };
  return { ok: true, label: materialCheckLabel(materials, properties) };
}

// The supports must hold every body against sliding and spinning (KOF-388).
function supportsRow(
  { constraints, planeMesh, bcGroups }: SolveSource,
  rigidBody: RigidBodyCheck,
): Check {
  const text = tr(solveMessages);
  if (constraints.length === 0) return { ok: false, label: text.noSupport };
  const applied = text.supportsApplied(
    new Set(constraints.map((c) => c.nodeId)).size,
  );
  if (rigidBody.status === "pending") return { ok: null, label: applied };
  if (rigidBody.status === "failed")
    return { ok: false, label: text.supportsCheckFailed(rigidBody.reason) };
  if (rigidBody.unheld !== null) return { ok: false, label: rigidBody.unheld };
  return { ok: planeMesh === null || bcGroups.length > 0, label: applied };
}

// A load, a prescribed displacement, a temperature change (KOF-449) or an
// acceleration: without any, the solve returns the trivial zero field.
function drives(model: SolveSource): Check {
  const text = tr(solveMessages);
  const loaded =
    model.planeMesh === null
      ? model.loads.length > 0 || model.surfaceLoads.length > 0
      : model.loadGroups.length > 0;
  if (loaded)
    return {
      ok: true,
      label: loadsSummary(loadCounts(model.loadGroups, model.couplingGroups)),
    };
  if (model.constraints.some((c) => prescribedValueOf(c) !== 0))
    return { ok: true, label: text.prescribedDrives };
  if (model.temperature !== null)
    return { ok: true, label: text.temperatureDrives };
  if (model.acceleration !== null)
    return { ok: true, label: text.accelerationDrives };
  return { ok: false, label: text.nothingDrives };
}

// Every load case is a solve of its own (KOF-685). The row counts the model's
// loads; a case nothing drives is named.
function drivingRow(model: SolveSource, cases: readonly DrivenCase[]): Check {
  const idle = cases.find(({ model: each }) => drives(each).ok !== true);
  if (idle === undefined) return drives(model);
  const row = drives(idle.model);
  return idle.loadCase === null
    ? row
    : {
        ...row,
        label: tr(loadCaseMessages).inCase(idle.loadCase.name, row.label),
      };
}

interface DrivenCase {
  loadCase: LoadCase | null;
  model: SolveSource;
}

/** The pre-flight rows of the case and whether it may be solved. The warnings
 *  among them do not stop the solve. */
export function staticChecks(
  model: SolveSource & Parameters<typeof meshStaleMessage>[0],
  cases: readonly DrivenCase[],
  refusal: string | null,
  rigidBody: RigidBodyCheck,
  nodeCount: NodeCountReading | null,
  warnings: Check[],
): { checks: Check[]; allOk: boolean } {
  const { nodes, elements } = model;
  const stale = meshStaleMessage(model);
  const mesh: Check = {
    ok: nodes.length > 0 && stale === null,
    label: meshCheckLabel(nodes.length > 0, nodeCount, elements.length, stale),
  };
  const material = materialRow(model);
  const supports = supportsRow(model, rigidBody);
  const driving = drivingRow(model, cases);
  // A solve may start before the rigid-body check has answered, or without it:
  // the solve makes the same check itself.
  const held =
    (model.planeMesh === null
      ? model.constraints.length > 0
      : model.bcGroups.length > 0) &&
    (rigidBody.status !== "done" || rigidBody.unheld === null);
  return {
    checks: [
      mesh,
      material,
      supports,
      driving,
      ...warnings,
      ...(refusal === null ? [] : [{ ok: false, label: refusal }]),
    ],
    allOk:
      mesh.ok === true &&
      material.ok === true &&
      held &&
      driving.ok === true &&
      refusal === null,
  };
}

/** Linear elements lock on a nearly incompressible material (KOF-400). */
export const incompressibleWarnings = (
  model: Pick<
    SolveSource,
    "elements" | "properties" | "materials" | "elementOrder"
  >,
): string[] => incompressibleFindings(model).map(incompressibleMessage);

/** A beam's joint is too soft on a thin plate (KOF-684). Needs the Rust module
 *  loaded. */
export const beamPlateWarnings = (model: BeamPlateInput) =>
  beamPlateFindings(model).map(beamPlateWarning);

/** The thin-wall warnings, naming only the remedies the model's routing takes. */
export function thinWallNotes(
  check: ThinWallCheck,
  solveModel: SolveModel | null,
): ThinWallWarning[] {
  if (solveModel === null || solveModel.kind !== "volume") return [];
  const bodies =
    check.status === "done"
      ? check.findings.map((finding) => finding.bodyId)
      : [];
  return thinWallWarnings(check, thinWallRemedies(solveModel, bodies));
}

// The thin-wall check of a solved result (KOF-274); none for a 2D model, which
// has no walls through its thickness to span, or for quadratic elements.
async function checkThinWalls(
  model: SolveSource,
  displacements: Float64Array,
  wanted: () => boolean,
): Promise<ThinWallCheck> {
  if (model.elementOrder !== 1 || model.planeMesh !== null)
    return NO_THIN_WALLS;
  try {
    const { findings } = await sendCheck<{ findings: ThinWallFinding[] }>(
      "thin_wall_check",
      {
        nodes: model.nodes,
        elements: model.elements,
        properties: model.properties,
        surfaceTriangles: model.surfaceTriangles,
        surfaceFaceIds: model.surfaceFaceIds,
        elementOrder: model.elementOrder,
        materials: model.materials,
        temperature: model.temperature,
        acceleration: model.acceleration,
        displacements,
      },
      wanted,
    );
    return { status: "done", findings };
  } catch (err) {
    if (err instanceof WorkerResetError || !(err instanceof Error)) throw err;
    console.error("[thin-wall check] failed:", err.message);
    return { status: "failed" };
  }
}

/** What the worker's solve answers for a model or one of its load cases. */
export type SolvedFields = Omit<SolverResult, "thinWalls" | "run">;

/** The result of a solved case. What the pre-flight showed goes with it into
 *  the report. A run no longer `wanted` ends with a WorkerResetError. */
export async function caseResult(
  model: SolveSource,
  solved: SolvedFields,
  { solveModel, route, choice }: ReturnType<typeof staticRoute>,
  wanted: () => boolean,
): Promise<SolverResult> {
  const { displacements, vonMises, stress, rotations } = solved;
  const { reactions, contact, plane, convergence } = solved;
  const thinWalls = await checkThinWalls(model, displacements, wanted);
  await loadFemModule();
  if (!wanted()) throw new WorkerResetError();
  // A model no route takes is refused by the worker, so it has no run to keep.
  const run: SolveRun | undefined =
    route === null || choice === null
      ? undefined
      : {
          path: route.path,
          preconditioner: choice.selected.method,
          elementOrder: model.elementOrder,
          largeDeformation: largeDeformationSetting(
            model.largeDeformation,
            model.loadIncrements,
          ),
          // The report lists the thin-wall warnings the result raised before
          // the ones the Solve panel showed.
          warnings: [
            ...[
              ...thinWallNotes(thinWalls, solveModel),
              ...beamPlateWarnings(model),
            ].map(({ message, detail }) =>
              [message, detail].filter((part) => part !== undefined).join(" "),
            ),
            ...incompressibleWarnings(model),
          ],
          materials: model.materials,
          properties: model.properties,
        };
  return {
    thinWalls,
    displacements,
    vonMises,
    stress,
    rotations,
    reactions,
    contact,
    plane,
    convergence,
    run,
  };
}
