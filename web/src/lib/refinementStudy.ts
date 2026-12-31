// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mesh refinement study (KOF-401): solve the same model on successively finer
// meshes and judge whether the result still depends on the mesh. This module
// holds the arithmetic — the sizes of each level and the convergence verdict;
// hooks/useRefinementStudy runs the meshes and solves.
//
// Each level asks for every element size divided by the study's ratio. The
// default √2 halves the size in two levels and keeps the finest of three
// levels at about 8× the elements of the first (a solid) instead of 64× for
// plain halving. The user sets the number of levels, the ratio and the error
// the verdict accepts (KOF-424). Netgen does not produce the sizes asked for
// (KOF-564), so the verdict fits each level's measured mean edge length.

import {
  formatExact,
  formatFixed,
  formatSignificant,
  parseStored,
} from "../i18n/numbers";
import { removedInterfaceIds, type BodyInterface } from "./interfaces";
import type { GeneralContactSetting } from "./contact";
import type { BodyAcceleration } from "../workers/solverTypes";
import { largeDeformationSetting } from "./solve/largeDeformation";
import {
  unconfirmedMaterialBodies,
  type MeshSizes,
  type Property,
} from "../store/geometrySlice";
import { intlTag, tr } from "../i18n/useLocale";
import { studiesMessages } from "../i18n/messages/studies";

export interface RefinementSettings {
  // Meshes the study solves, the current one included.
  levels: number;
  // Each level's element sizes are the level before's divided by this.
  ratio: number;
  // The max displacement is converged when its estimated discretisation error
  // is below this fraction of its value.
  tolerance: number;
}

// The settings as typed: the target is a percentage.
export interface RefinementSettingsInput {
  levels: string;
  ratio: string;
  tolerance: string;
}

export type RefinementFieldErrors = Partial<
  Record<keyof RefinementSettingsInput, string>
>;

export const DEFAULT_REFINEMENT_SETTINGS: RefinementSettings = {
  levels: 3,
  ratio: Math.SQRT2,
  tolerance: 0.02,
};

export const DEFAULT_REFINEMENT_INPUT: RefinementSettingsInput = {
  levels: String(DEFAULT_REFINEMENT_SETTINGS.levels),
  ratio: String(DEFAULT_REFINEMENT_SETTINGS.ratio),
  tolerance: String(DEFAULT_REFINEMENT_SETTINGS.tolerance * 100),
};

// The ratios the panel offers, gentle to steep.
export const REFINEMENT_RATIOS: readonly number[] = [Math.SQRT2, 1.5, 2];

export function ratioLabel(ratio: number): string {
  const intl = intlTag();
  if (ratio === Math.SQRT2) return `√2 ≈ ${formatFixed(ratio, 2, intl)}`;
  if (ratio === 2) return tr(studiesMessages).ratioHalves;
  return formatExact(ratio, intl);
}

// A peak stress that grows by more than this fraction at every refinement is
// not converging: it sits on a singularity (a re-entrant corner, a point
// support or load) where the exact stress is infinite.
const STRESS_RISE = 0.05;
// The study stops before a level whose mesh would have more nodes than this:
// beyond it a browser solve takes minutes and can run out of memory.
export const STUDY_NODE_BUDGET = 250_000;

const LEVELS_RANGE = { min: 2, max: 6 };
const RATIO_RANGE = { min: 1, max: 2 };
const TOLERANCE_PERCENT_RANGE = { min: 0.1, max: 20 };

// The typed settings, or why each invalid one is refused. Nothing falls back
// to a default: an invalid field blocks the run.
export function parseRefinementSettings(input: RefinementSettingsInput): {
  settings: RefinementSettings | null;
  errors: RefinementFieldErrors;
} {
  const errors: RefinementFieldErrors = {};
  const number = (text: string) => parseStored(text);
  const levels = number(input.levels);
  if (
    !Number.isInteger(levels) ||
    levels < LEVELS_RANGE.min ||
    levels > LEVELS_RANGE.max
  )
    errors.levels = tr(studiesMessages).levelsError(
      LEVELS_RANGE.min,
      LEVELS_RANGE.max,
    );
  const ratio = number(input.ratio);
  if (
    !Number.isFinite(ratio) ||
    ratio <= RATIO_RANGE.min ||
    ratio > RATIO_RANGE.max
  )
    errors.ratio = tr(studiesMessages).ratioError(
      RATIO_RANGE.min,
      RATIO_RANGE.max,
    );
  const percent = number(input.tolerance);
  if (
    !Number.isFinite(percent) ||
    percent < TOLERANCE_PERCENT_RANGE.min ||
    percent > TOLERANCE_PERCENT_RANGE.max
  )
    errors.tolerance = tr(studiesMessages).toleranceError(
      TOLERANCE_PERCENT_RANGE.min,
      TOLERANCE_PERCENT_RANGE.max,
    );
  return Object.keys(errors).length > 0
    ? { settings: null, errors }
    : {
        settings: { levels, ratio, tolerance: percent / 100 },
        errors,
      };
}

// One solved level of the study.
export interface StudyLevel {
  // The element sizes the level asked the mesher for.
  sizes: MeshSizes;
  // The mean length of the mesh's element edges, as the Mesh step measures
  // it (KOF-497), mm: the size the level has, which the verdict fits.
  meanEdgeLength: number;
  nodes: number;
  elements: number;
  // Largest nodal displacement magnitude, mm.
  maxDisplacement: number;
  // Largest nodal (averaged) von Mises stress, MPa; null when the solve
  // returned no stress.
  maxVonMises: number | null;
}

// The significant digits of a level's element size: the study lists its
// levels and meshes them at the same sizes.
const LEVEL_SIZE_DIGITS = 3;

// An element size as the user would type it: 16, 11.3, 8.
export function sizeLabel(mm: number): string {
  return formatSignificant(mm, LEVEL_SIZE_DIGITS, intlTag());
}

function levelSize(mm: number): number {
  return Number(mm.toPrecision(LEVEL_SIZE_DIGITS));
}

// The element sizes of level `level`: every size of the base mesh divided by
// ratio^level, rounded to the digits the study lists (KOF-630). Level 0 is the
// base mesh as typed; the convergence fit uses measured edge lengths, so the
// rounding does not enter it.
export function levelSizes(
  base: MeshSizes,
  level: number,
  ratio: number,
): MeshSizes {
  if (!Number.isInteger(level) || level < 0)
    throw new Error(
      `A refinement level is a whole number from 0 — got ${level}`,
    );
  if (!(ratio > 1))
    throw new Error(
      `A refinement ratio must be above 1 to refine — got ${ratio}`,
    );
  if (level === 0) return base;
  const scale = ratio ** level;
  const finer = (size: number) => levelSize(size / scale);
  return {
    max: finer(base.max),
    min: finer(base.min),
    regions: Object.fromEntries(
      Object.entries(base.regions).map(([id, size]) => [id, finer(size)]),
    ),
    faces: Object.fromEntries(
      Object.entries(base.faces).map(([id, size]) => [id, finer(size)]),
    ),
  };
}

// Nodes the solver works on, of a mesh with `vertices` vertices: a quadratic
// tetrahedron adds a node on each edge, about seven per vertex on a Netgen
// mesh.
export function solverNodes(vertices: number, elementOrder: number): number {
  return elementOrder === 2 ? 8 * vertices : vertices;
}

// Nodes the next level's mesh will have, roughly: a mesh `dimension`-
// dimensional in its elements gains ratio^dimension times the nodes.
export function nextLevelNodes(
  nodes: number,
  dimension: 2 | 3,
  ratio: number,
): number {
  return nodes * ratio ** dimension;
}

// φ(h) = φ∞ + C·hᵖ fitted to a mesh sequence: in the app the Rust fit,
// extrapolateToZeroSize (lib/zeroSizeExtrapolation.ts). Results not in the
// asymptotic range come back refused; bad input throws.
export type ZeroSizeFit =
  | { kind: "fit"; limit: number; order: number }
  | { kind: "refused"; reason: string };
export type Extrapolator = (
  sizes: Float64Array,
  values: Float64Array,
) => ZeroSizeFit;

export interface ConvergenceAssessment {
  // Change of each level's max displacement / max von Mises from the level
  // before, as a fraction of the previous level's value; null for the first level
  // (and for stress on a level without one).
  displacementChanges: (number | null)[];
  stressChanges: (number | null)[];
  // How the error was estimated: by extrapolating the levels to zero element
  // size, by the last change alone (two levels, too few to fit), or not at all
  // because the levels are not in the asymptotic range.
  method: "extrapolation" | "last-change" | "not-asymptotic";
  // Extrapolation only: the observed order of convergence and the max
  // displacement extrapolated to zero element size.
  observedOrder: number | null;
  extrapolated: number | null;
  // Estimated relative error of the finest level's max displacement; null
  // when the levels are not in the asymptotic range.
  estimatedError: number | null;
  // Why the fit refused the levels; null unless not in the asymptotic range.
  refusal: string | null;
  converged: boolean;
  // The peak stress grew at every refinement and is still growing.
  stressRising: boolean;
}

function relativeChange(previous: number, current: number): number {
  return (current - previous) / previous;
}

// The fit needs three levels for its three unknowns (φ∞, C and p); with two,
// the last change is the only estimate there is. Levels the fit refuses are
// reported as not in the asymptotic range and never as converged.
export function assessConvergence(
  levels: StudyLevel[],
  tolerance: number,
  extrapolate: Extrapolator,
): ConvergenceAssessment {
  if (levels.length < 2)
    throw new Error(
      `A refinement study needs at least two levels to compare — got ${levels.length}`,
    );
  const disp = levels.map((l) => l.maxDisplacement);
  const finest = disp[disp.length - 1];
  if (disp.some((f) => f === 0))
    throw new Error(
      "A level's max displacement is zero — the model is not loaded, so there is nothing to converge",
    );
  const sizes = levels.map((l) => l.meanEdgeLength);
  const unmeasured = sizes.findIndex((h) => !(Number.isFinite(h) && h > 0));
  if (unmeasured >= 0)
    throw new Error(
      `Level ${unmeasured + 1} has no measured mean edge length (got ${sizes[unmeasured]})`,
    );

  const displacementChanges = disp.map((f, i) =>
    i === 0 ? null : relativeChange(disp[i - 1], f),
  );
  const stressChanges = levels.map((l, i) => {
    const prev = i === 0 ? null : levels[i - 1].maxVonMises;
    return prev === null || prev === 0 || l.maxVonMises === null
      ? null
      : relativeChange(prev, l.maxVonMises);
  });
  const rises = stressChanges.slice(1);
  const stressRising =
    rises.length > 0 &&
    rises.every((c) => c !== null && c > 0) &&
    (rises[rises.length - 1] as number) > STRESS_RISE;
  const changes = { displacementChanges, stressChanges, stressRising };

  if (levels.length === 2) {
    const estimatedError = Math.abs(relativeChange(disp[0], finest));
    return {
      ...changes,
      method: "last-change",
      observedOrder: null,
      extrapolated: null,
      estimatedError,
      refusal: null,
      converged: estimatedError < tolerance,
    };
  }
  const fit = extrapolate(Float64Array.from(sizes), Float64Array.from(disp));
  if (fit.kind === "refused")
    return {
      ...changes,
      method: "not-asymptotic",
      observedOrder: null,
      extrapolated: null,
      estimatedError: null,
      refusal: fit.reason,
      converged: false,
    };
  const estimatedError = Math.abs((fit.limit - finest) / fit.limit);
  return {
    ...changes,
    method: "extrapolation",
    observedOrder: fit.order,
    extrapolated: fit.limit,
    estimatedError,
    refusal: null,
    converged: estimatedError < tolerance,
  };
}

// The physical model a study holds fixed across its levels: materials, the CAD
// bodies' settings, the supports, loads, ties, contacts and couplings, the
// element order, the large deformation and the solver. The node ids of the groups, a coupling's reference node and
// the sections a mesh derived are left out — those change with every mesh. Comparing two fingerprints tells whether
// the user edited the model while the study ran.
export interface StudyModel {
  materials: unknown[];
  properties: { sourceBodyId?: number }[];
  bcGroups: unknown[];
  loadGroups: unknown[];
  // The case the levels solve (KOF-685).
  activeLoadCaseId: number | null;
  tieGroups: unknown[];
  contactGroups: unknown[];
  couplingGroups: unknown[];
  // A temperature change is a load like the groups (KOF-449).
  temperature: { formula: string } | null;
  acceleration: BodyAcceleration | null;
  generalContact: GeneralContactSetting | null;
  largeDeformation: boolean;
  loadIncrements: number;
  elementOrder: number;
  solverMethod: string | null;
  // A removed interface parts the bodies the levels mesh (KOF-541).
  interfaces: BodyInterface[] | null;
}

export function studyFingerprint(model: StudyModel): string {
  return JSON.stringify(
    {
      materials: model.materials,
      // A derived section has a source body; a CAD body has none (isCadBody).
      properties: model.properties.filter((p) => p.sourceBodyId === undefined),
      bcGroups: model.bcGroups,
      loadGroups: model.loadGroups,
      tieGroups: model.tieGroups,
      contactGroups: model.contactGroups,
      couplingGroups: model.couplingGroups,
      temperature: model.temperature,
      acceleration: model.acceleration,
      generalContact: model.generalContact,
      // As the solve reads it: the increments only while it is on.
      largeDeformation: largeDeformationSetting(
        model.largeDeformation,
        model.loadIncrements,
      ),
      elementOrder: model.elementOrder,
      solverMethod: model.solverMethod,
      // Only in a model with several, so one with one load case keeps its own.
      ...(model.activeLoadCaseId === null
        ? {}
        : { activeLoadCaseId: model.activeLoadCaseId }),
      // Only when one is removed, so a bonded model's fingerprint, and a study
      // saved before interfaces could be removed, stay as they were.
      ...(removedInterfaceIds(model.interfaces).length > 0
        ? { removedInterfaces: removedInterfaceIds(model.interfaces) }
        : {}),
    },
    (key, value: unknown) =>
      key === "nodeIds" || key === "refNodeId" ? undefined : value,
  );
}

// A level whose solve moved nothing has no displacement to converge: the loads
// act only where the supports hold the part. Refused with the level's size.
export function checkLevelDisplacement(
  maxDisplacement: number,
  size: number,
): void {
  if (maxDisplacement === 0)
    throw new Error(tr(studiesMessages).movedNothing(sizeLabel(size)));
}

// A finer level's mesh can add a body that the body table did not have
// (KOF-413). Its material is only an offer, so the level is not solved: the
// study stops, naming the size and the bodies.
export function checkLevelMaterials(
  properties: Property[],
  size: number,
): void {
  const ids = unconfirmedMaterialBodies(properties);
  if (ids.length === 0) return;
  throw new Error(
    ids.length === 1
      ? tr(studiesMessages).addedBody(sizeLabel(size), ids[0])
      : tr(studiesMessages).addedBodies(sizeLabel(size), ids.join(", ")),
  );
}

// A fraction as a percentage the way the user typed it: 2, 0.5.
export function percentLabel(fraction: number): string {
  return formatSignificant(fraction * 100, 3, intlTag());
}

// The verdict in one line, for the panel, the chart and the report.
export function verdictLine(
  assessment: ConvergenceAssessment,
  tolerance: number,
): {
  converged: boolean;
  text: string;
} {
  const text = tr(studiesMessages);
  if (assessment.estimatedError === null)
    return { converged: false, text: text.notAsymptotic };
  // One decimal: an error below 0.1 % reads as "within 0.1 %", a true bound.
  const error = `${formatFixed(Math.max(assessment.estimatedError * 100, 0.1), 1, intlTag())} %`;
  return assessment.converged
    ? { converged: true, text: text.converged(error) }
    : {
        converged: false,
        text: text.notConverged(error, percentLabel(tolerance)),
      };
}
