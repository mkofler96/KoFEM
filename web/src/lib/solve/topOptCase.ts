// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The topology optimization of the open model: whether it can be run, and its
// run. The Optimize panel (hooks/useTopOpt) and the command line
// (headless/main) both go through here, so what one refuses the other refuses
// too, as for the static case (staticCase.ts).

import type { NodeCountReading } from "../../hooks/useMeshStatistics";
import { tr } from "../../i18n/useLocale";
import { optimizeMessages } from "../../i18n/messages/optimize";
import { planeMessages } from "../../i18n/messages/plane";
import { solveMessages } from "../../i18n/messages/solve";
import {
  isCadBody,
  unconfirmedMaterialBodies,
  unconfirmedMaterialMessage,
} from "../../store/geometrySlice";
import type { ModelState } from "../../store/modelStore";
import type { DensityResult } from "../../store/topOptSlice";
import { sendToWorker } from "../../workers/sharedWorker";
import type {
  LoadPathCheckPayload,
  TopOptLoadCase,
  TopOptPayload,
} from "../../workers/solverTypes";
import {
  loadCounts,
  loadsSummary,
  materialCheckLabel,
  meshCheckLabel,
} from "../modelDisplay";
import type { Check } from "../preflight";
import { passiveElements, roleOf } from "../regions";
import { finishedOutcome } from "../topOptConvergence";
import { parseTopOptSettings } from "../topOptSettings";
import type { TopOptSettings } from "./contracts.js";
import { largeDeformationSetting } from "./largeDeformation";
import { prescribedValueOf } from "./messageDefaults";
import type { PlaneReading } from "./planePayload";
import {
  topOptContactRefusal,
  topOptGeneralContactRefusal,
  topOptLargeDeformationRefusal,
  topOptTieRefusal,
} from "./refusals";
import {
  aboutCase,
  casesRefusal,
  shownCase,
  type CaseModel,
  type CasesSource,
} from "./staticCases";
import type { LoadPathCheck, TopOptRunResult } from "./topOptRust.js";

/** What the optimizer reads of the model. */
export type TopOptSource = CasesSource &
  Pick<ModelState, "bcGroups" | "activeLoadCaseId">;

const planeOf = ({ input }: PlaneReading) =>
  input === null ? {} : { plane: input };

// A load case as the optimizer carries it: its loads and its weight in the
// mean compliance.
function topOptCase({ loadCase, model, plane }: CaseModel): TopOptLoadCase {
  if (loadCase === null)
    throw new Error("a load case of several has no weight");
  return {
    weight: loadCase.weight,
    loads: model.loads,
    surfaceLoads: model.surfaceLoads,
    ...planeOf(plane),
  };
}

const largeDeformationOf = (model: TopOptSource) =>
  largeDeformationSetting(model.largeDeformation, model.loadIncrements);

/** What the worker optimizes, or measures the full part of. */
export function topOptPayload(
  model: TopOptSource,
  cases: CaseModel[],
  settings: TopOptSettings,
): TopOptPayload {
  const { plane } = shownCase(cases, model.activeLoadCaseId);
  return {
    nodes: model.nodes,
    elements: model.elements,
    materials: model.materials,
    properties: model.properties,
    constraints: model.constraints,
    loads: model.loads,
    surfaceLoads: model.surfaceLoads,
    temperature: model.temperature,
    acceleration: model.acceleration,
    tieGroups: model.tieGroups,
    couplings: model.couplingGroups,
    contacts: model.contactGroups,
    generalContact: model.generalContact,
    largeDeformation: largeDeformationOf(model),
    ...planeOf(plane),
    ...(cases.length > 1 ? { loadCases: cases.map(topOptCase) } : {}),
    settings,
  };
}

/** With the elements of the bodies that are not shaped. */
const withPassive = (
  { elements, properties }: TopOptSource,
  settings: TopOptSettings,
): TopOptSettings => ({
  ...settings,
  passive: passiveElements(elements, properties),
});

/** Runs the optimization. Each iteration's design goes to whoever set the
 *  worker's progress callback. */
export async function runTopOpt(
  model: TopOptSource,
  cases: CaseModel[],
  settings: TopOptSettings,
): Promise<DensityResult> {
  const { converged, ...design } = await sendToWorker<TopOptRunResult>(
    "optimize_topology",
    topOptPayload(model, cases, withPassive(model, settings)),
    "optimize",
  );
  return { ...design, outcome: finishedOutcome(converged), run: settings };
}

/** Whether a design still joins its loads to its supports through whole elements
 *  at the density it is shown at. It takes no solve. */
export const checkTopOptLoadPath = (
  model: TopOptSource,
  cases: CaseModel[],
  settings: TopOptSettings,
  density: Float64Array,
): Promise<LoadPathCheck> =>
  sendToWorker<LoadPathCheck>(
    "check_load_path",
    {
      ...topOptPayload(model, cases, withPassive(model, settings)),
      density,
    } satisfies LoadPathCheckPayload,
    null,
  );

/** The pre-flight of an optimization. `caseChecks` are what the static case
 *  checks too, `checks` the optimization's own rows, each only when it blocks
 *  the run. `modelOk` says whether the optimizer takes the model, whatever the
 *  settings. */
export function topOptChecks(
  model: TopOptSource,
  cases: CaseModel[],
  topOpt: ModelState["topOpt"],
  meshStale: string | null,
  nodeCount: NodeCountReading | null,
) {
  const { nodes, elements, materials, properties, constraints } = model;
  const { tieGroups, couplingGroups } = model;
  const text = tr(optimizeMessages);
  const solveText = tr(solveMessages);

  const meshOk = nodes.length > 0 && meshStale === null;
  // Every body must resolve to an existing material — same rule as the solve.
  const materialsExist =
    materials.length > 0 &&
    properties.every((p) => materials.some((m) => m.id === p.materialId));
  // A body the mesh added was offered a material nobody chose (KOF-413).
  const unconfirmedMaterial = unconfirmedMaterialMessage(
    unconfirmedMaterialBodies(properties),
  );
  const matOk = materialsExist && unconfirmedMaterial === null;
  // A 2D model is optimized on its plane solve input (KOF-611), with the
  // supports and loads the 2D solve applies to the section's edges.
  const { plane } = shownCase(cases, model.activeLoadCaseId);
  const planeRefusal = casesRefusal(
    cases.map((each) => ({
      loadCase: each.loadCase,
      refusal: each.plane.refusal,
    })),
  );
  const is2D = model.planeMesh !== null;
  const bcOk = is2D ? model.bcGroups.length > 0 : constraints.length > 0;
  // Minimum-compliance TO needs external work to minimize, so an applied load
  // is required (a prescribed-displacement-only model is degenerate here) —
  // unlike the static solve, which a non-zero prescribed displacement drives.
  // Every load case is a compliance of its own (KOF-685), so each needs one.
  const unloaded = cases.find(({ model: each }) =>
    is2D
      ? each.loadGroups.length === 0
      : each.loads.length === 0 && each.surfaceLoads.length === 0,
  );
  const loadOk = unloaded === undefined;

  const hasShells = elements.some((e) => e.type === "CTRIA3");

  // The optimizer refuses a non-zero prescribed displacement. Catch it in
  // pre-flight and explain, rather than enable a run that predictably fails.
  const hasPrescribed =
    plane.input !== null
      ? plane.input.supports.some((support) =>
          [support.ux, support.uy].some(
            (value) => value !== undefined && value !== 0,
          ),
        )
      : constraints.some((c) => prescribedValueOf(c) !== 0);

  // The stress constraint is implemented for the all-solid SIMP path only.
  // Shells, and any coupling (which routes even an all-solid model to the
  // coupled optimizer), reach an optimizer that rejects it (topOptRust.ts),
  // so block the run in pre-flight rather than let it fail in the worker. The
  // level-set panel hides the constraint and does not send it.
  const stressed = topOpt.method === "simp" && topOpt.stressConstraint;
  const stressOnShell =
    stressed && !is2D && (hasShells || couplingGroups.length > 0);
  const stressOn2D = stressed && is2D;

  const { settings, errors } = parseTopOptSettings(topOpt);
  // The level-set optimizer (crates/kofem-fem/src/topology/level_set.rs) runs
  // on solid meshes and minimizes compliance only; SIMP covers the rest.
  const levelSet = topOpt.method === "level_set";
  // Regions fixed as Keep solid / Keep empty (KOF-257) are left out of the
  // design; with none left to shape there is nothing to optimize.
  const noDesignRegion = properties
    .filter((p) => isCadBody(p) && !p.suppressed)
    .every((p) => roleOf(p) !== "design");
  // No optimizer applies a tie: the worker refuses a tied model (routeTopOpt)
  // with the same words, so say so before the run.
  const tieRefusal = topOptTieRefusal(tieGroups);
  const contactRefusal =
    topOptContactRefusal(model.contactGroups) ??
    topOptGeneralContactRefusal(model.generalContact);
  const largeDeformationRefusal = topOptLargeDeformationRefusal(
    largeDeformationOf(model),
  );

  const caseChecks: Check[] = [
    {
      ok: meshOk,
      label: meshCheckLabel(
        nodes.length > 0,
        nodeCount,
        elements.length,
        meshStale,
      ),
    },
    {
      ok: matOk,
      label:
        materials.length === 0
          ? solveText.noMaterial
          : !materialsExist
            ? solveText.deletedMaterial
            : unconfirmedMaterial !== null
              ? unconfirmedMaterial
              : materialCheckLabel(materials, properties),
    },
    {
      ok: bcOk,
      label: bcOk
        ? solveText.supportsApplied(
            new Set(constraints.map((c) => c.nodeId)).size,
          )
        : solveText.noSupport,
    },
    {
      ok: loadOk,
      label: loadOk
        ? loadsSummary(loadCounts(model.loadGroups, couplingGroups))
        : aboutCase(unloaded.loadCase, text.noLoads),
    },
  ];
  // Of the model, whatever the settings are.
  const modelBlockers = [
    tieRefusal,
    contactRefusal,
    largeDeformationRefusal,
    noDesignRegion ? text.noDesignRegion : null,
    hasPrescribed ? text.prescribedDisplacements : null,
    planeRefusal,
  ];
  const blockers = [
    settings === null
      ? text.fixSettings(Object.values(errors).join("; "))
      : null,
    ...modelBlockers,
    levelSet && hasShells ? text.levelSetShells : null,
    // A coupling routes even an all-solid model to the coupled optimizer,
    // which runs SIMP only (solver.worker.ts handleTopOpt).
    levelSet && couplingGroups.length > 0 ? text.levelSetCouplings : null,
    levelSet && topOpt.objective !== "min_compliance"
      ? text.levelSetObjective
      : null,
    stressOnShell ? text.stressOnShells : null,
    levelSet && is2D ? tr(planeMessages).topOptLevelSetRefusal : null,
    stressOn2D ? tr(planeMessages).topOptStressRefusal : null,
  ].filter((label): label is string => label !== null);

  const modelOk =
    caseChecks.every(({ ok }) => ok === true) &&
    modelBlockers.every((label) => label === null);
  return {
    settings,
    errors,
    caseChecks,
    checks: blockers.map((label): Check => ({ ok: false, label })),
    modelOk,
    allOk: modelOk && blockers.length === 0,
  };
}
