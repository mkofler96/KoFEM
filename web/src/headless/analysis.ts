// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The steps of a static analysis without a window, for a job (main) and for a
// study file (runStudy): open the part, check, mesh and solve.

import { useModelStore } from "../store/modelStore";
import type { HostMessage } from "../lib/embedMessages";
import { loadFemModule } from "../lib/femModule";
import { prepareHostBolts } from "../lib/hostBolts";
import { applyHostMaterials } from "../lib/hostMaterials";
import { meshNodeCount } from "../lib/meshStatistics";
import { meshOpenModel } from "../lib/meshOpenModel";
import { openCadGeometry } from "../lib/openCadGeometry";
import {
  checkRigidBody,
  incompressibleWarnings,
  NO_THIN_WALLS,
  NOTHING_LOOSE,
  rigidBodyModel,
  staticChecks,
  thinWallNotes,
} from "../lib/solve/staticCase";
import {
  caseModels,
  casesRefusal,
  payloadCases,
  routedCases,
  shownCase,
  solveCases,
  storeCaseResults,
  type SolvedCase,
} from "../lib/solve/staticCases";
import { applyCase, prepareMesh, type StaticSetup } from "./setup";

export type Part = Extract<HostMessage, { kofem: "open" }>;

const store = () => useModelStore.getState();
const always = () => true;
export const say = (line: object) => console.log(JSON.stringify(line));
export const stage = (name: string) => say({ stage: name });

/** Opens the part as a host's page would, still without its bolts. */
export async function openPart(
  part: Pick<Part, "name" | "step" | "materials">,
): Promise<void> {
  stage("Reading the part");
  if (!(await openCadGeometry(part.step, "step", part.name, always)))
    throw new Error("the STEP file has no geometry");
  if (part.materials) applyHostMaterials(part.materials);
}

/** Links what the bolts go through, on faces that are not cut any more; what
 *  could not be linked is answered. */
export async function linkBolts(bolts: Part["bolts"]): Promise<string[]> {
  try {
    await prepareHostBolts(bolts);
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
  const cases = routedCases(caseModels(model));
  const refusal = casesRefusal(
    cases.map(({ loadCase, routed }) => ({
      loadCase,
      refusal: routed.refusal,
    })),
  );
  const { routed } = shownCase(cases, model.activeLoadCaseId);
  const asked = rigidBodyModel(model, null, refusal);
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
    cases,
    refusal,
    rigidBody,
    count,
    warnings.map((label) => ({ ok: false, label })),
  );
  return {
    cases,
    answer: {
      ready: allOk,
      checks: checks.map(({ ok, label }) => ({ ok, says: label })),
    },
  };
}

/** What the solves warned of, once each. */
export const solveWarnings = (solved: SolvedCase[]): string[] => [
  ...new Set(solved.flatMap(({ result }) => result.run?.warnings ?? [])),
];

/** Meshes the open part and puts the supports and loads on it. */
export async function meshCase(setup: StaticSetup): Promise<void> {
  prepareMesh(setup);
  stage("Meshing");
  const overlaps = await meshOpenModel(always);
  if (overlaps !== null)
    throw new Error(
      overlaps.some(({ kind }) => kind === "self-intersection")
        ? "faces of the part touch or run through each other: no element size can mesh it, correct the part"
        : `the surface mesh runs into itself at ${overlaps.length} places: try smaller elements`,
    );
  applyCase(setup);
}

/** Meshes the open part and solves every load case on it; without results
 *  where the Solve panel would not solve it. */
export async function solveCase(setup: StaticSetup) {
  await meshCase(setup);
  const { cases, answer } = await check();
  if (!answer.ready) return { answer, solved: null };
  stage("Solving");
  const solved = await solveCases(payloadCases(cases), always, stage);
  storeCaseResults(solved);
  return { answer, solved };
}
