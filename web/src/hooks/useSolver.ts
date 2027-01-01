// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useFemModule } from "./useFemModule";
import { useMeshNodeCount } from "./useMeshStatistics";
import { useEffect, useMemo, useState } from "react";
import { requireTerms } from "../store/termsGate";
import { useModelStore } from "../store/modelStore";
import type { Check, CheckAction } from "../lib/preflight";
import { preconditionerName } from "../lib/solve/amg";
import { beamPlateFindings, beamPlateWarning } from "../lib/solve/beamPlate";
import {
  checkRigidBody,
  incompressibleWarnings,
  NO_THIN_WALLS,
  NOTHING_LOOSE,
  rigidBodyModel,
  staticChecks,
  thinWallNotes,
  type RigidBodyCheck,
} from "../lib/solve/staticCase";
import {
  casesRefusal,
  payloadCases,
  routedCases,
  shownCase,
  solveCases,
  storeCaseResults,
} from "../lib/solve/staticCases";
import { appendWorkerLog, useWorkerLogs } from "./useWorkerLogs";
import { useCaseModels } from "./useCaseModels";
import {
  classifyFailure,
  startTimer,
  track,
  trackSolveCompleted,
  workflowParams,
} from "../lib/analytics";
import { failureNotice, type FailureNotice } from "../lib/solve/failureAdvice";
import { tr, useT } from "../i18n/useLocale";
import { solveMessages } from "../i18n/messages/solve";

// Static solve: owns the pre-flight readiness checks, the worker's solve
// protocol and result storage (displacements + von Mises), the solver log
// stream (issue #278 — same live progress feed as the mesher, including the
// CG residual minimization), and the hand-off to results mode.
export function useSolver() {
  const { model, cases } = useCaseModels();
  const {
    nodes,
    elements,
    materials,
    properties,
    constraints,
    elementOrder,
    tieGroups,
    couplingGroups,
    contactGroups,
    generalContact,
    largeDeformation,
    loadIncrements,
    surfaceTriangles,
    surfaceFaceIds,
  } = model;
  const setMode = useModelStore((s) => s.setMode);
  const setElementOrder = useModelStore((s) => s.setElementOrder);
  // A solve or a study runs with the settings it started with.
  const settingsLocked = useModelStore(
    (s) => s.activeRun?.kind === "solve" || s.activeRun?.kind === "study",
  );
  const setSolverMethod = useModelStore((s) => s.setSolverMethod);
  const setLargeDeformation = useModelStore((s) => s.setLargeDeformation);
  const setLoadIncrements = useModelStore((s) => s.setLoadIncrements);
  const [error, setError] = useState<FailureNotice | null>(null);
  const text = useT(solveMessages);
  const { logs, startRun, finishRun, failRun, dropRun } =
    useWorkerLogs("solve");

  const solveNodes = useMeshNodeCount();
  const routed = routedCases(cases);
  const shown = shownCase(routed, model.activeLoadCaseId);
  const { plane } = shown;
  const { solveModel, choice } = shown.routed;
  const refusal = casesRefusal(
    routed.map((each) => ({
      loadCase: each.loadCase,
      refusal: each.routed.refusal,
    })),
  );

  // The refusal the solve would make for a loose body, checked in the worker on
  // the model the route solves (KOF-388): it says which body is loose and how.
  // Changing a load does not re-run it.
  const [rigidBody, setRigidBody] = useState<RigidBodyCheck>(NOTHING_LOOSE);
  useEffect(() => {
    let current = true;
    const checked = rigidBodyModel(
      {
        nodes,
        elements,
        materials,
        properties,
        constraints,
        elementOrder,
        tieGroups,
        couplingGroups,
        contactGroups,
        generalContact,
        surfaceTriangles,
        surfaceFaceIds,
      },
      plane.input,
      refusal,
    );
    if (checked === null) {
      setRigidBody(NOTHING_LOOSE);
      return;
    }
    setRigidBody({ status: "pending" });
    void checkRigidBody(checked, () => current).then((answer) => {
      if (current) setRigidBody(answer);
    });
    return () => {
      current = false;
    };
  }, [
    nodes,
    elements,
    materials,
    properties,
    constraints,
    elementOrder,
    tieGroups,
    couplingGroups,
    contactGroups,
    generalContact,
    surfaceTriangles,
    surfaceFaceIds,
    refusal,
    plane.input,
  ]);

  // Linear tets on a thin wall that bends give too-stiff results (KOF-274).
  // The check reads the solved result (KOF-665), so it is stored with that
  // result: a change that clears the result clears the check with it.
  const thinWallCheck = useModelStore(
    (s) => s.result?.thinWalls ?? NO_THIN_WALLS,
  );
  const incompressible = useMemo(
    () =>
      incompressibleWarnings({ elements, properties, materials, elementOrder }),
    [elements, properties, materials, elementOrder],
  );
  const { ready: femReady } = useFemModule();
  // A beam that ends on a thin plate is too soft there (KOF-684).
  const beamPlates = useMemo(
    () =>
      femReady
        ? beamPlateFindings({
            nodes,
            elements,
            properties,
            constraints,
            surfaceTriangles,
            surfaceFaceIds,
          })
        : [],
    [
      femReady,
      nodes,
      elements,
      properties,
      constraints,
      surfaceTriangles,
      surfaceFaceIds,
    ],
  );
  const quadraticAction: CheckAction = {
    label: text.useQuadratic,
    run: () => setElementOrder(2),
    disabled: settingsLocked,
  };
  const { checks, allOk } = staticChecks(
    model,
    cases,
    refusal,
    rigidBody,
    solveNodes,
    [
      ...thinWallNotes(thinWallCheck, solveModel).map(
        ({ message, detail, quadratic }): Check => ({
          ok: false,
          label: message,
          detail,
          action: quadratic ? quadraticAction : undefined,
        }),
      ),
      ...beamPlates.map(beamPlateWarning).map(({ message, detail }): Check => ({
        ok: false,
        label: message,
        detail,
      })),
      ...incompressible.map((label): Check => ({ ok: false, label })),
    ],
  );
  const solverNote =
    choice === null || choice.selected.unavailable === null
      ? null
      : text.methodNotAvailable(
          preconditionerName(choice.selected.method),
          choice.selected.unavailable,
        );

  function solve() {
    requireTerms(solveNow);
  }

  function solveNow() {
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const runId = beginRun("solve");
    if (runId === null) return;
    startRun();
    const workflow = workflowParams();
    const elapsed = startTimer();
    track("solve_started", { ...workflow, analysis_type: "static" });
    let toSolve: ReturnType<typeof payloadCases>;
    try {
      toSolve = payloadCases(routed);
    } catch (err) {
      // A 2D model's group that cannot act in the plane (lib/planeLoads); the
      // panel names it before the solve, so this is the same refusal.
      endRun(runId);
      dropRun();
      if (!(err instanceof Error)) throw err;
      setError(failureNotice(classifyFailure(err), err.message));
      return;
    }
    solveCases(
      toSolve,
      () => runIsActive(runId),
      (line) => appendWorkerLog("solve", line),
    )
      .then((solved) => {
        storeCaseResults(solved);
        finishRun();
        trackSolveCompleted({
          ...workflow,
          analysis_type: "static",
          duration_bucket: elapsed(),
        });
        setMode("results");
      })
      .catch((err) => {
        const failure = classifyFailure(err);
        // A solve whose model is gone (New analysis) or has changed failed for
        // nobody.
        if (!runIsActive(runId)) dropRun();
        else {
          console.error("[solve] solver failed:", err.message);
          failRun();
          setError(
            failureNotice(failure, tr(solveMessages).solverError(err.message)),
          );
        }
        track("solve_failed", {
          ...workflow,
          analysis_type: "static",
          duration_bucket: elapsed(),
          ...failure,
        });
      })
      .finally(() => endRun(runId));
  }

  // Expose for Playwright E2E tests — allows bypassing the button's disabled-state
  // timing uncertainty in CI without requiring UI interaction.
  useEffect(() => {
    (
      window as Window & { __kofemTriggerSolve?: () => void }
    ).__kofemTriggerSolve = solve;
  });

  return {
    solve,
    error,
    setError,
    allOk,
    checks,
    elementOrder,
    solverChoice: choice,
    setSolverMethod,
    largeDeformation,
    setLargeDeformation,
    loadIncrements,
    setLoadIncrements,
    solverNote,
    logs,
  };
}
