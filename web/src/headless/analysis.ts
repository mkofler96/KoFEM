// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The steps of a static analysis without a window, for a job (main) and for a
// study file (runStudy): open the part, check, mesh and solve.

import { useModelStore } from "../store/modelStore";
import type { SolverResult } from "../store/resultsSlice";
import type { HostMessage } from "../lib/embedMessages";
import { loadFemModule } from "../lib/femModule";
import { prepareHostBolts } from "../lib/hostBolts";
import { applyHostMaterials } from "../lib/hostMaterials";
import { meshNodeCount } from "../lib/meshStatistics";
import { meshOpenModel } from "../lib/meshOpenModel";
import { openCadGeometry } from "../lib/openCadGeometry";
import { solvePayload } from "../lib/solve/payload";
import {
  checkRigidBody,
  incompressibleWarnings,
  NO_THIN_WALLS,
  NOTHING_LOOSE,
  rigidBodyModel,
  solveStatic,
  staticChecks,
  staticRoute,
  thinWallNotes,
} from "../lib/solve/staticCase";
import { applyCase, prepareMesh, type StaticSetup } from "../lib/staticSetup";
import { picksOnMesh } from "./setup";

export type Part = Extract<HostMessage, { kofem: "open" }>;

const store = () => useModelStore.getState();
const always = () => true;
export const say = (line: object) => console.log(JSON.stringify(line));
export const stage = (name: string) => say({ stage: name });

/** Opens the part as a host's page would; what it could not take is answered. */
export async function openPart(
  part: Pick<Part, "name" | "step" | "materials" | "bolts">,
): Promise<string[]> {
  stage("Reading the part");
  if (!(await openCadGeometry(part.step, "step", part.name, always)))
    throw new Error("the STEP file has no geometry");
  if (part.materials) applyHostMaterials(part.materials);
  try {
    await prepareHostBolts(part.bolts);
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return [err.message];
  }
  return [];
}

/** The Solve panel's checks, answered. */
export async function check() {
  stage("Checking");
  await loadFemModule();
  const model = store();
  if (model.planeMesh !== null)
    throw new Error("2D models are solved in the app only");
  const plane = { input: null, refusal: null };
  const routed = staticRoute(model, plane);
  const asked = rigidBodyModel(model, null, routed.refusal);
  const rigidBody =
    asked === null ? NOTHING_LOOSE : await checkRigidBody(asked, always);
  const { nodes, elements, elementOrder } = model;
  const count =
    elements.length === 0
      ? null
      : {
          kind: "value" as const,
          nodes: meshNodeCount(nodes, elements, elementOrder),
        };
  const thinWalls = model.result?.thinWalls ?? NO_THIN_WALLS;
  const warnings = [
    ...thinWallNotes(thinWalls, routed.solveModel).map(
      ({ message }) => message,
    ),
    ...incompressibleWarnings(model),
  ];
  const { checks, allOk } = staticChecks(
    model,
    routed.refusal,
    rigidBody,
    count,
    warnings.map((label) => ({ ok: false, label })),
  );
  return {
    routed,
    answer: {
      ready: allOk,
      checks: checks.map(({ ok, label }) => ({ ok, says: label })),
    },
  };
}

/** Meshes the open part and solves the case on it; without a result where the
 *  Solve panel would not solve it. */
export async function solveCase(setup: StaticSetup) {
  prepareMesh(setup);
  stage("Meshing");
  const overlaps = await meshOpenModel(always);
  if (overlaps !== null)
    throw new Error(
      `the surface mesh runs into itself at ${overlaps.length} places: try smaller elements`,
    );
  applyCase(setup, picksOnMesh);
  const { routed, answer } = await check();
  if (!answer.ready) return { answer, result: null };
  stage("Solving");
  const model = store();
  const result: SolverResult = await solveStatic(
    model,
    solvePayload(model),
    routed,
    always,
  );
  store().setResult(result);
  return { answer, result };
}
