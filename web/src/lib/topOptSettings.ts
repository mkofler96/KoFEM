// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type {
  TopOptNumericField,
  TopOptSettingsState,
} from "../store/modelStore";
import type { TopOptSettings } from "./solve/contracts.js";
import { tr } from "../i18n/useLocale";
import { parseStored } from "../i18n/numbers";
import { optimizeMessages } from "../i18n/messages/optimize";

// Compliance fᵀu in the app's units: forces in N, displacements in mm.
export const COMPLIANCE_UNIT = "N·mm";

export type FieldErrors = Partial<Record<TopOptNumericField, string>>;

// Parse and validate the raw setting strings into the TopOptSettings block.
// Only the fields relevant to the chosen objective are checked — the constraint
// field switches with the objective — and the ranges match the optimizer's own
// checks (crates/kofem-fem/src/topology) so a run never reaches it only to be
// rejected there. Returns the settings when every relevant field is valid, plus
// a per-field error map for inline messages. House rule (no silent fallbacks):
// an unparseable or out-of-range field is an explicit error and blocks the run,
// never a quietly substituted default.
export function parseTopOptSettings(state: TopOptSettingsState): {
  settings: TopOptSettings | null;
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};
  const text = tr(optimizeMessages);

  // Validate one numeric field: parse it, apply the predicate, and record a
  // clear message on failure. Returns the parsed value regardless so callers
  // can build the settings object once `errors` is known to be empty.
  const num = (
    field: TopOptNumericField,
    raw: string,
    ok: (value: number) => boolean,
    requirement: string,
  ): number => {
    const parsed = parseStored(raw);
    if (!Number.isFinite(parsed) || !ok(parsed))
      errors[field] =
        raw.trim() === ""
          ? text.requirementMissing(requirement)
          : text.requirementGot(requirement, raw);
    return parsed;
  };

  // The level set has no SIMP penalty and no MMA move limit; those fields are
  // hidden in its panel, so they are neither validated nor sent.
  const simp = state.method === "simp";
  // The max-stress constraint is SIMP-only too (KOF-236): hidden in the
  // level-set panel, so neither validated nor sent there.
  const stressOn = simp && state.stressConstraint;
  const penalty = simp
    ? num(
        "penalty",
        state.penalty,
        (value) => value >= 1,
        text.penaltyRequirement,
      )
    : undefined;
  // Blank asks the optimizer to size it from the mesh (KOF-629).
  const filterRadius: TopOptSettings["filterRadius"] =
    state.filterRadius.trim() === ""
      ? "auto"
      : num(
          "filterRadius",
          state.filterRadius,
          (value) => value > 0,
          simp ? text.filterRequirement : text.lengthRequirement,
        );
  const moveLimit = simp
    ? num(
        "moveLimit",
        state.moveLimit,
        (value) => value > 0 && value <= 1,
        text.moveLimitRequirement,
      )
    : undefined;
  const maxIterations = num(
    "maxIterations",
    state.maxIterations,
    (value) => Number.isInteger(value) && value > 0,
    text.maxIterationsRequirement,
  );
  const tolerance = num(
    "tolerance",
    state.tolerance,
    (value) => value > 0,
    text.toleranceRequirement,
  );

  const constraints: TopOptSettings["constraints"] = {};
  if (state.objective === "min_compliance") {
    const volfrac = num(
      "volumeFraction",
      state.volumeFraction,
      (value) => value > 0 && value < 1,
      text.volumeFractionRequirement,
    );
    constraints.volumeFraction = volfrac;
  } else if (stressOn && state.complianceLimit.trim() === "") {
    // A stress-bounded min_volume run needs no compliance limit (KOF-236): a
    // blank field means "none", which the optimizer accepts with maxStress
    // present.
  } else {
    const limit = num(
      "complianceLimit",
      state.complianceLimit,
      (value) => value > 0,
      stressOn ? text.complianceOrBlankRequirement : text.complianceRequirement,
    );
    constraints.complianceLimit = limit;
  }

  let stress: TopOptSettings["stress"];
  if (stressOn) {
    constraints.maxStress = num(
      "maxStress",
      state.maxStress,
      (value) => value > 0,
      text.maxStressRequirement,
    );
    const aggregationP = num(
      "stressP",
      state.stressP,
      (value) => value >= 1,
      text.aggregationRequirement,
    );
    stress = { aggregation: state.stressAggregation, p: aggregationP };
  }

  if (Object.keys(errors).length > 0) return { settings: null, errors };
  return {
    settings: {
      method: state.method,
      objective: state.objective,
      constraints,
      ...(stress ? { stress } : {}),
      penalty,
      filterRadius,
      moveLimit,
      maxIterations,
      tolerance,
      keepLoadsAndSupportsSolid: state.keepLoadsAndSupportsSolid,
      // The level-set method draws a sharp boundary without it.
      projection: state.projection && state.method === "simp",
    },
    errors,
  };
}

// Two settings blocks hold the same fields with the same values, whatever
// order their keys were written in; a key set to undefined counts as absent.
export function sameTopOptSettings(
  lhs: TopOptSettings,
  rhs: TopOptSettings,
): boolean {
  return sameValue(lhs, rhs);
}

function sameValue(lhs: unknown, rhs: unknown): boolean {
  if (Array.isArray(lhs) || Array.isArray(rhs))
    return (
      Array.isArray(lhs) &&
      Array.isArray(rhs) &&
      lhs.length === rhs.length &&
      lhs.every((value, index) => sameValue(value, rhs[index]))
    );
  if (
    typeof lhs !== "object" ||
    typeof rhs !== "object" ||
    lhs === null ||
    rhs === null
  )
    return Object.is(lhs, rhs);
  const defined = (record: object) =>
    Object.entries(record).filter(([, value]) => value !== undefined);
  const left = defined(lhs);
  const right = new Map(defined(rhs));
  return (
    left.length === right.size &&
    left.every(
      ([key, value]) => right.has(key) && sameValue(value, right.get(key)),
    )
  );
}

// The run that measures the full part for a minimum-volume limit (KOF-629):
// SIMP without a stress limit. Its other settings do not reach the full-part
// solve, so the panel's fields are not read.
export function fullPartSettings(
  passive: TopOptSettings["passive"],
): TopOptSettings {
  return {
    method: "simp",
    objective: "min_compliance",
    constraints: { volumeFraction: 1 },
    filterRadius: "auto",
    maxIterations: 1,
    tolerance: 0.01,
    // The full part is solid throughout.
    keepLoadsAndSupportsSolid: false,
    projection: false,
    ...(passive === undefined ? {} : { passive }),
  };
}
