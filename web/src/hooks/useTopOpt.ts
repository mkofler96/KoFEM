// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMeshNodeCount } from "./useMeshStatistics";
import { useEffect } from "react";
import type { Check } from "../lib/preflight";
import { requireTerms, termsAgreed } from "../store/termsGate";
import { useModelStore } from "../store/modelStore";
import { selectRunning } from "../store/runSlice";
import type {
  TopOptHistoryEntry,
  TopOptSettings,
} from "../lib/solve/contracts.js";
import {
  loadCounts,
  loadsSummary,
  materialCheckLabel,
  meshCheckLabel,
} from "../lib/modelDisplay";
import { sendToWorker, setProgressCallback } from "../workers/sharedWorker";
import { cancelRun } from "../workers/cancelRun";
import { WorkerResetError } from "../lib/workerError";
import { useWorkerLogs } from "./useWorkerLogs";
import {
  classifyFailure,
  startTimer,
  track,
  trackSolveCompleted,
  workflowParams,
} from "../lib/analytics";
import {
  isCadBody,
  meshStaleMessage,
  unconfirmedMaterialBodies,
  unconfirmedMaterialMessage,
} from "../store/geometrySlice";
import { passiveElements, roleOf } from "../lib/regions";
import {
  topOptContactRefusal,
  topOptGeneralContactRefusal,
  topOptLargeDeformationRefusal,
  topOptTieRefusal,
} from "../lib/solve/refusals";
import { prescribedValueOf } from "../lib/solve/messageDefaults";
import { failureNotice, plainNotice } from "../lib/solve/failureAdvice";
import { largeDeformationSetting } from "../lib/solve/largeDeformation";
import { tr, useT } from "../i18n/useLocale";
import { optimizeMessages } from "../i18n/messages/optimize";
import { planeMessages } from "../i18n/messages/plane";
import {
  aboutCase,
  casesRefusal,
  shownCase,
  type CaseModel,
} from "../lib/solve/staticCases";
import type { PlaneReading } from "../lib/solve/planePayload";
import { useCaseModels } from "./useCaseModels";
import { fullPartSettings, parseTopOptSettings } from "../lib/topOptSettings";
import type {
  LoadPathCheckPayload,
  TopOptLoadCase,
  TopOptPayload,
} from "../workers/solverTypes";
import { solveMessages } from "../i18n/messages/solve";
import { finishedOutcome, lacksLoadPathCheck } from "../lib/topOptConvergence";
import type { LoadPathCheck } from "../lib/solve/topOptRust.js";

export type { FieldErrors } from "../lib/topOptSettings";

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

// Topology optimization: the run hook mirroring useSolver (KOF-232). Owns the
// pre-flight readiness checks, the setting validation, the worker's
// optimize_topology protocol (KOF-231) and its live iteration log stream, and
// the hand-off to Results with the density field. While the run is active each
// streamed iteration density lands in `liveDensity` for the viewport (KOF-240).
// Cancelling stops the worker (cancelRun) and keeps the last streamed design,
// marked "Cancelled at iteration N — not converged" (KOF-629).
export function useTopOpt() {
  const { model, cases } = useCaseModels();
  // Couplings join solid bodies and idealised shells in the coupled TO path
  // (KOF-237), exactly as the static solve consumes them. No optimizer applies
  // a tie yet, so a tied model is refused (KOF-353), nor solves contact
  // (KOF-485).
  const {
    nodes,
    elements,
    materials,
    properties,
    constraints,
    temperature,
    acceleration,
    tieGroups,
    couplingGroups,
    contactGroups,
    generalContact,
    planeMesh,
    bcGroups,
    loadGroups,
  } = model;
  const topOpt = useModelStore((s) => s.topOpt);
  const text = useT(optimizeMessages);
  const solveText = useT(solveMessages);
  const largeDeformationRun = largeDeformationSetting(
    model.largeDeformation,
    model.loadIncrements,
  );
  const isOptimizing = useModelStore(selectRunning("optimize"));
  const setDensityResult = useModelStore((s) => s.setDensityResult);
  const setLiveDensity = useModelStore((s) => s.setLiveDensity);
  // In the store, not the component: the run hands off to Results as it
  // starts, so the panel that started it is gone by the time it fails.
  const error = useModelStore((s) => s.topOptError);
  const setError = useModelStore((s) => s.setTopOptError);
  const { logs, clearLogs } = useWorkerLogs("optimize");

  // A mesh made before a body was suppressed or restored, or an interface
  // removed, is another assembly than the model.
  const meshStale = useModelStore(meshStaleMessage);
  const solveNodes = useMeshNodeCount();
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
  const is2D = planeMesh !== null;
  const bcOk = is2D ? bcGroups.length > 0 : constraints.length > 0;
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

  const shellElements = elements.filter((e) => e.type === "CTRIA3");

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
  const stressOnShell =
    topOpt.method === "simp" &&
    topOpt.stressConstraint &&
    !is2D &&
    (shellElements.length > 0 || couplingGroups.length > 0);
  const stressOn2D =
    topOpt.method === "simp" && topOpt.stressConstraint && is2D;

  const { settings, errors } = parseTopOptSettings(topOpt);
  const settingsOk = settings !== null;
  // The level-set optimizer (crates/kofem-fem/src/topology/level_set.rs) runs
  // on solid meshes and minimizes compliance only; SIMP covers the rest.
  const levelSet = topOpt.method === "level_set";
  const levelSetShellBlock = levelSet && shellElements.length > 0;
  const levelSetPlaneBlock = levelSet && is2D;
  // A coupling routes even an all-solid model to the coupled optimizer, which
  // runs SIMP only (solver.worker.ts handleTopOpt).
  const levelSetCouplingBlock = levelSet && couplingGroups.length > 0;
  const levelSetObjectiveBlock =
    levelSet && topOpt.objective !== "min_compliance";
  // Regions fixed as Keep solid / Keep empty (KOF-257) are left out of the
  // design; with none left to shape there is nothing to optimize.
  const noDesignRegion = properties
    .filter((p) => isCadBody(p) && !p.suppressed)
    .every((p) => roleOf(p) !== "design");
  // No optimizer applies a tie: the worker refuses a tied model (routeTopOpt)
  // with the same words, so say so before the run.
  const tieRefusal = topOptTieRefusal(tieGroups);
  const contactRefusal =
    topOptContactRefusal(contactGroups) ??
    topOptGeneralContactRefusal(generalContact);
  const largeDeformationRefusal =
    topOptLargeDeformationRefusal(largeDeformationRun);
  // What the model must be for the optimizer to take it, whatever the
  // settings: the full-part solve for a minimum-volume limit waits for it too.
  const modelOk =
    planeRefusal === null &&
    tieRefusal === null &&
    contactRefusal === null &&
    largeDeformationRefusal === null &&
    !noDesignRegion &&
    meshOk &&
    matOk &&
    bcOk &&
    loadOk &&
    !hasPrescribed;
  const allOk =
    modelOk &&
    !levelSetPlaneBlock &&
    !stressOn2D &&
    !levelSetShellBlock &&
    !levelSetCouplingBlock &&
    !levelSetObjectiveBlock &&
    !stressOnShell &&
    settingsOk;

  // What the worker optimizes, or measures the full part of.
  function payload(runSettings: TopOptSettings): TopOptPayload {
    return {
      nodes,
      elements,
      materials,
      properties,
      constraints,
      loads: model.loads,
      surfaceLoads: model.surfaceLoads,
      temperature,
      acceleration,
      tieGroups,
      couplings: couplingGroups,
      contacts: contactGroups,
      generalContact,
      largeDeformation: largeDeformationRun,
      ...planeOf(plane),
      ...(cases.length > 1 ? { loadCases: cases.map(topOptCase) } : {}),
      settings: runSettings,
    };
  }

  function optimize() {
    requireTerms(optimizeNow);
  }

  function optimizeNow() {
    // __kofemTriggerOptimize (E2E) can reach this without the button's gate, so
    // re-check the settings here rather than trust the caller.
    if (!settings) {
      setError(
        plainNotice(
          tr(optimizeMessages).settingsInvalid(
            Object.values(errors).join("; "),
          ),
        ),
      );
      return;
    }
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const run = beginRun("optimize");
    if (run === null) return;
    setError(null);
    // Straight to Results → Density, as the mesh refinement study goes to its
    // chart: the density streams there live, and the panel switches to the
    // convergence chart.
    useModelStore.getState().startTopOptRun();
    clearLogs();
    setProgressCallback((progress) =>
      useModelStore.getState().streamLiveDesign(progress, settings),
    );
    const workflow = workflowParams();
    const elapsed = startTimer();
    track("solve_started", { ...workflow, analysis_type: "topology" });
    sendToWorker<{
      density: Float64Array;
      levelSet?: Float64Array;
      history: TopOptHistoryEntry[];
      converged: boolean;
      iterations: number;
      lengthScale: number;
      fullCompliance: number;
      loadPathBroken?: boolean;
    }>(
      "optimize_topology",
      payload({ ...settings, passive: passiveElements(elements, properties) }),
      "optimize",
    )
      .then((result) => {
        if (!runIsActive(run)) throw new WorkerResetError();
        const { converged, ...design } = result;
        setDensityResult({
          ...design,
          outcome: finishedOutcome(converged),
          run: settings,
        });
        trackSolveCompleted({
          ...workflow,
          analysis_type: "topology",
          duration_bucket: elapsed(),
        });
      })
      .catch((err) => {
        // Cancelled, or the model was replaced: nothing failed.
        if (!runIsActive(run)) return;
        console.error("[topopt] optimization failed:", err.message);
        const failure = classifyFailure(err);
        setError(
          failureNotice(
            failure,
            tr(optimizeMessages).optimizationError(err.message),
          ),
        );
        track("solve_failed", {
          ...workflow,
          analysis_type: "topology",
          duration_bucket: elapsed(),
          ...failure,
        });
      })
      .finally(() => {
        setProgressCallback(null);
        setLiveDensity(null);
        endRun(run);
      });
  }

  // Expose for Playwright E2E — bypass the button's disabled-state timing.
  useEffect(() => {
    (
      window as Window & { __kofemTriggerOptimize?: () => void }
    ).__kofemTriggerOptimize = optimize;
  });

  // A run asked for from a panel ("Run again with 2N iterations", KOF-412):
  // start it here. The request is taken from the store, not from this render:
  // StrictMode replays the effect with the same closure, and the Optimize
  // panel and Results may both hold this hook — one run, not one per caller.
  const runRequested = useModelStore((s) => s.topOptRunRequested);
  useEffect(() => {
    if (!runRequested) return;
    const state = useModelStore.getState();
    if (!state.topOptRunRequested) return;
    state.clearTopOptRunRequest();
    if (state.activeRun !== null) return;
    if (allOk) optimize();
    else setError(plainNotice(tr(optimizeMessages).rerunBlocked));
  });

  // Minimum volume with no measured full part (KOF-629): solve it once while
  // the worker is free, as a run of its own (KOF-617).
  const fullPartWanted = useModelStore((s) => s.fullPartWanted);
  const workerFree = useModelStore((s) => s.activeRun === null);
  useEffect(() => {
    if (!fullPartWanted || !workerFree || !modelOk) return;
    // Not agreeing to the Terms (KOF-661) leaves the limit to the user, as
    // cancelling the measurement does.
    requireTerms(measureFullPart, {
      declined: () => useModelStore.getState().abandonFullPart(),
    });
  });
  function measureFullPart() {
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const run = beginRun("fullPart");
    if (run === null) return;
    sendToWorker<{ compliance: number }>(
      "full_part_compliance",
      payload(fullPartSettings(passiveElements(elements, properties))),
      null,
    )
      .then(({ compliance }) => {
        if (runIsActive(run))
          useModelStore.getState().setFullPartCompliance(compliance);
      })
      .catch((err: Error) => {
        // Cancelled, or the model changed and it is solved again.
        if (!runIsActive(run)) return;
        console.error("[topopt] the full-part solve failed:", err.message);
        useModelStore.getState().abandonFullPart();
        setError(
          failureNotice(
            classifyFailure(err),
            tr(optimizeMessages).fullPartError(err.message),
          ),
        );
      })
      .finally(() => endRun(run));
  }
  const measuringFullPart = useModelStore(selectRunning("fullPart"));

  // A design from a file that does not record the load-path check (KOF-671):
  // make it while the worker is free, on the run its settings describe.
  // Opening a file never asks for the Terms, so until they are agreed to the
  // check waits for the user to start it.
  const checkWanted = useModelStore((s) => s.loadPathCheckWanted);
  const uncheckedDesign = useModelStore((s) =>
    s.densityResult !== null && lacksLoadPathCheck(s.densityResult)
      ? s.densityResult
      : null,
  );
  const checkable = uncheckedDesign?.run !== undefined && modelOk;
  useEffect(() => {
    if (checkWanted && workerFree && checkable && termsAgreed()) startCheck();
  });
  function startCheck() {
    const designRun = uncheckedDesign?.run;
    if (!uncheckedDesign || designRun === undefined)
      throw new Error("there is no unchecked design with its settings");
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const run = beginRun("loadPathCheck");
    if (run === null) return;
    useModelStore.getState().takeLoadPathCheck();
    setError(null);
    sendToWorker<LoadPathCheck>(
      "check_load_path",
      {
        ...payload({
          ...designRun,
          passive: passiveElements(elements, properties),
        }),
        density: uncheckedDesign.density,
      } satisfies LoadPathCheckPayload,
      null,
    )
      .then(({ loadPathBroken, lengthScale }) => {
        if (runIsActive(run))
          useModelStore
            .getState()
            .setLoadPathCheck({ loadPathBroken, lengthScale });
      })
      .catch((err: Error) => {
        // Cancelled, or the model was replaced.
        if (!runIsActive(run)) return;
        console.error("[topopt] the load-path check failed:", err.message);
        setError(
          failureNotice(
            classifyFailure(err),
            tr(optimizeMessages).loadPathCheckError(err.message),
          ),
        );
      })
      .finally(() => endRun(run));
  }
  const checkingLoadPath = useModelStore(selectRunning("loadPathCheck"));

  // What the static case checks: the Optimize panel folds it into the static
  // case's row while it passes (lib/preflight).
  const caseChecks: Check[] = [
    {
      ok: meshOk,
      label: meshCheckLabel(
        nodes.length > 0,
        solveNodes,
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
        ? loadsSummary(loadCounts(loadGroups, couplingGroups))
        : aboutCase(unloaded.loadCase, text.noLoads),
    },
  ];

  // The optimization's own rows, each only when it blocks the run: the
  // settings show their values in their fields.
  const blockers: (string | null)[] = [
    settingsOk ? null : text.fixSettings(Object.values(errors).join("; ")),
    tieRefusal,
    contactRefusal,
    largeDeformationRefusal,
    noDesignRegion ? text.noDesignRegion : null,
    levelSetShellBlock ? text.levelSetShells : null,
    levelSetCouplingBlock ? text.levelSetCouplings : null,
    levelSetObjectiveBlock ? text.levelSetObjective : null,
    hasPrescribed ? text.prescribedDisplacements : null,
    stressOnShell ? text.stressOnShells : null,
    planeRefusal,
    levelSetPlaneBlock ? tr(planeMessages).topOptLevelSetRefusal : null,
    stressOn2D ? tr(planeMessages).topOptStressRefusal : null,
  ];
  const checks: Check[] = blockers
    .filter((label): label is string => label !== null)
    .map((label) => ({ ok: false, label }));

  return {
    optimize,
    cancel: () => {
      useModelStore.getState().keepCancelledDesign();
      cancelRun("optimize");
    },
    measuringFullPart,
    // The limit is then left to the user.
    cancelFullPart: () => {
      useModelStore.getState().abandonFullPart();
      cancelRun("fullPart");
    },
    // Whether the design shown may fall apart without saying so.
    loadPathUnchecked: uncheckedDesign !== null,
    checkingLoadPath,
    // Null when the file does not hold what the check needs.
    checkLoadPath: checkable ? () => requireTerms(startCheck) : null,
    cancelLoadPathCheck: () => cancelRun("loadPathCheck"),
    error,
    setError,
    isOptimizing,
    allOk,
    caseChecks,
    checks,
    errors,
    logs,
  };
}
