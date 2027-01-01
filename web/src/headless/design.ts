// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A topology optimization without a window: a study's settings on the model,
// its run, and what came of it, in numbers and as the shape Results shows.

import {
  buildSmoothDensityStl,
  elementMeasures,
  levelSetField,
  nodalDensity,
} from "../lib/densityField";
import { orderedDesignElements } from "../lib/designElements";
import { loadFemModule } from "../lib/femModule";
import { meshNodeCount } from "../lib/meshStatistics";
import { roleOf, type OptimizationRole } from "../lib/regions";
import { piecesOf } from "../lib/shapePieces";
import type { TopOptSettings } from "../lib/solve/contracts.js";
import { caseModels } from "../lib/solve/staticCases";
import {
  checkTopOptLoadPath,
  runTopOpt,
  topOptChecks,
} from "../lib/solve/topOptCase";
import type { StudyOptimization, StudyRole } from "../lib/study/read";
import {
  loadPathBrokenNotice,
  notConvergedNotice,
} from "../lib/topOptConvergence";
import { meshStaleMessage } from "../store/geometrySlice";
import { useModelStore, type ModelState } from "../store/modelStore";
import type { DensityResult } from "../store/topOptSlice";
import { DEFAULT_DENSITY_THRESHOLD } from "../store/viewSlice";
import { setProgressCallback } from "../workers/sharedWorker";
import { meshCase, stage } from "./analysis";
import type { StaticSetup } from "./setup";

const store = () => useModelStore.getState();

const ROLES: Record<StudyRole, OptimizationRole> = {
  "keep-solid": "solid",
  "keep-empty": "void",
};
const OBJECTIVES = {
  "min-compliance": "min_compliance",
  "min-volume": "min_volume",
} as const;

export interface DesignSetup extends StaticSetup {
  optimization: StudyOptimization;
  /** The bodies that are not shaped. */
  roles: { body: number; role: StudyRole }[];
}

/** The settings as the Optimize panel would hold them; what the study leaves
 *  out stays as the panel has it at first. */
function applySettings({ optimization, roles }: DesignSetup): void {
  const model = store();
  for (const { body, role } of roles)
    model.setRegionOptimizationRole(body, ROLES[role]);
  // Before the objective, which would measure a limit it does not find.
  if (optimization.complianceLimit !== undefined)
    model.setTopOptSetting(
      "complianceLimit",
      String(optimization.complianceLimit),
    );
  model.setTopOptObjective(OBJECTIVES[optimization.objective]);
  if (optimization.stressLimit !== undefined) {
    model.setStressConstraint(true);
    model.setTopOptSetting("maxStress", String(optimization.stressLimit));
  }
  for (const field of [
    "volumeFraction",
    "filterRadius",
    "maxIterations",
  ] as const) {
    const value = optimization[field];
    if (value !== undefined) model.setTopOptSetting(field, String(value));
  }
  if (optimization.keepLoadsAndSupportsSolid !== undefined)
    model.setKeepLoadsAndSupportsSolid(optimization.keepLoadsAndSupportsSolid);
}

const checksOf = (
  model: ModelState,
  cases: ReturnType<typeof caseModels>,
): ReturnType<typeof topOptChecks> =>
  topOptChecks(model, cases, model.topOpt, meshStaleMessage(model), {
    kind: "value",
    nodes: meshNodeCount(model.nodes, model.elements, model.elementOrder),
  });

/** Meshes the open part and optimizes it; without a design where the Optimize
 *  panel would not run it. */
export async function optimizeCase(setup: DesignSetup) {
  applySettings(setup);
  await meshCase(setup);
  stage("Checking");
  await loadFemModule();
  const model = store();
  const cases = caseModels(model);
  const { settings, caseChecks, checks, allOk } = checksOf(model, cases);
  const answer = {
    ready: allOk,
    checks: [...caseChecks, ...checks].map(({ ok, label }) => ({
      ok,
      says: label,
    })),
  };
  if (!allOk || settings === null) return { answer, design: null };
  stage("Optimizing");
  setProgressCallback(({ it, history }) => {
    const kept = Math.round(100 * history[history.length - 1].volume);
    stage(
      `Optimizing: ${kept} % of the volume after iteration ${it} of at most ${settings.maxIterations}`,
    );
  });
  try {
    const design = await runTopOpt(model, cases, settings);
    store().setDensityResult(design);
    return { answer, design: await withLoadPath(store(), design) };
  } finally {
    setProgressCallback(null);
  }
}

/** Facets have a thickness in place of a volume. */
const isSolid = (elements: ModelState["elements"]): boolean =>
  elements.every(({ type }) => type !== "CTRIA3");

const rounded = (value: number) => Number(value.toPrecision(4));
const GRAMS = 1e6;

/** What the shape and the full part weigh, in g; null where a body has no
 *  density, or has a thickness in place of a volume. */
function masses(
  { nodes, elements, properties, materials }: ModelState,
  density: Float64Array,
) {
  const perVolume = new Map(
    properties.map((property) => {
      const material = materials.find(({ id }) => id === property.materialId);
      const empty = roleOf(property) === "void";
      return [property.id, empty ? 0 : (material?.density ?? NaN)];
    }),
  );
  const ordered = orderedDesignElements(elements);
  if (!isSolid(ordered)) return null;
  let kept = 0;
  let full = 0;
  elementMeasures(nodes, ordered).forEach((volume, index) => {
    const body = perVolume.get(ordered[index].propertyId);
    if (body === undefined)
      throw new Error(`no body has the id ${ordered[index].propertyId}`);
    full += body * volume;
    kept += density[index] * body * volume;
  });
  return Number.isFinite(full)
    ? { kept: rounded(kept * GRAMS), full: rounded(full * GRAMS) }
    : null;
}

/** The settings of a run, by the study's names. */
export function describeSettings(run: TopOptSettings) {
  const { volumeFraction, complianceLimit, maxStress } = run.constraints;
  const objective =
    run.objective === "min_volume" ? "min-volume" : "min-compliance";
  return {
    objective,
    ...(volumeFraction !== undefined && { volumeFraction }),
    ...(complianceLimit !== undefined && { complianceLimit }),
    ...(maxStress !== undefined && { stressLimit: maxStress }),
    maxIterations: run.maxIterations,
    keepLoadsAndSupportsSolid: run.keepLoadsAndSupportsSolid,
  };
}

/** The design with whether it holds together. A run itself looks only at one that
 *  converged, which the app then warns of; here nobody sees the shape, so each is
 *  looked at. It is not saved: the app offers an unfinished design more iterations. */
export async function withLoadPath(
  model: ModelState,
  design: DensityResult,
): Promise<DensityResult> {
  if (design.loadPathBroken !== undefined || design.run === undefined)
    return design;
  await loadFemModule();
  const cases = caseModels(model);
  // Such as a saved one, where the model is no longer one to optimize.
  if (!checksOf(model, cases).modelOk) return design;
  const { loadPathBroken, lengthScale } = await checkTopOptLoadPath(
    model,
    cases,
    design.run,
    design.density,
  );
  return { ...design, loadPathBroken, lengthScale };
}

/** What a design and its shape come to: g, N·mm, MPa and mm. */
export function summarizeDesign(
  model: ModelState,
  design: DensityResult,
  shape: Uint8Array<ArrayBuffer> | null,
) {
  const last = design.history.at(-1);
  if (last === undefined) throw new Error("the design has no iteration");
  const { run, lengthScale, fullCompliance, loadPathBroken } = design;
  return {
    ...(run && { settings: describeSettings(run) }),
    outcome: design.outcome,
    iterations: design.iterations,
    volumeFraction: rounded(last.volume),
    mass: masses(model, design.density),
    compliance: rounded(last.compliance),
    ...(fullCompliance !== undefined && {
      fullCompliance: rounded(fullCompliance),
    }),
    ...(last.max_stress !== undefined && { stress: rounded(last.max_stress) }),
    ...(lengthScale !== undefined && { filterRadius: rounded(lengthScale) }),
    ...(loadPathBroken !== undefined && { loadPathBroken }),
    ...(shape && isSolid(model.elements) && { pieces: piecesOf(shape.buffer) }),
  };
}

/** What a person would be told of the design in Results, and would see of its
 *  shape there. */
export function designNotes(
  design: DensityResult,
  { pieces }: ReturnType<typeof summarizeDesign>,
): string[] {
  const apart =
    pieces !== undefined && pieces > 1
      ? `The shape is in ${pieces} pieces that do not touch: a member about one element thick fades away in it. Use smaller elements or a larger filterRadius, or let it keep more.`
      : null;
  return [
    notConvergedNotice(design),
    loadPathBrokenNotice(design, "en"),
    apart,
  ].filter((note): note is string => note !== null);
}

/** The smooth shape that Results shows and exports, a binary STL in mm; null where
 *  nothing is dense enough to be shown. */
export function shapeOf(
  { nodes, elements }: Pick<ModelState, "nodes" | "elements">,
  { density, levelSet }: DensityResult,
): Uint8Array<ArrayBuffer> | null {
  const field = levelSet
    ? levelSetField(levelSet)
    : nodalDensity(nodes, elements, density);
  const stl =
    field &&
    buildSmoothDensityStl(
      nodes,
      elements,
      field,
      DEFAULT_DENSITY_THRESHOLD,
      levelSet ? "level set" : "density",
    );
  return stl && new Uint8Array(stl);
}

/** The shape of a run that just ended, which has to have one. */
export function foundShape(
  model: ModelState,
  design: DensityResult,
): Uint8Array<ArrayBuffer> {
  const shape = shapeOf(model, design);
  if (shape === null)
    throw new Error(
      `after ${design.iterations} iterations nothing is denser than ${DEFAULT_DENSITY_THRESHOLD}, so there is no shape yet: allow more iterations, or let it keep more`,
    );
  return shape;
}
