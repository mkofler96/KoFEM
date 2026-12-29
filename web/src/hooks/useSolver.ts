// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMeshNodeCount } from "./useMeshStatistics";
import { useEffect, useMemo, useState } from "react";
import { requireTerms } from "../store/termsGate";
import { useModelStore } from "../store/modelStore";
import type { Check, CheckAction } from "../lib/preflight";
import { solvePayload } from "../lib/solve/payload";
import type { SolvePayload } from "../workers/solverTypes";
import { preconditionerName } from "../lib/solve/amg";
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
  type RigidBodyCheck,
} from "../lib/solve/staticCase";
import { useWorkerLogs } from "./useWorkerLogs";
import { usePlaneSolveInput } from "./usePlaneSolveInput";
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
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const materials = useModelStore((s) => s.materials);
  const properties = useModelStore((s) => s.properties);
  const constraints = useModelStore((s) => s.constraints);
  const loads = useModelStore((s) => s.loads);
  const bcGroups = useModelStore((s) => s.bcGroups);
  const loadGroups = useModelStore((s) => s.loadGroups);
  const planeMesh = useModelStore((s) => s.planeMesh);
  const surfaceLoads = useModelStore((s) => s.surfaceLoads);
  const temperature = useModelStore((s) => s.temperature);
  const acceleration = useModelStore((s) => s.acceleration);
  const setResult = useModelStore((s) => s.setResult);
  const setMode = useModelStore((s) => s.setMode);
  const elementOrder = useModelStore((s) => s.elementOrder);
  const setElementOrder = useModelStore((s) => s.setElementOrder);
  // A solve or a study runs with the settings it started with.
  const settingsLocked = useModelStore(
    (s) => s.activeRun?.kind === "solve" || s.activeRun?.kind === "study",
  );
  const solverMethod = useModelStore((s) => s.solverMethod);
  const setSolverMethod = useModelStore((s) => s.setSolverMethod);
  const tieGroups = useModelStore((s) => s.tieGroups);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const contactGroups = useModelStore((s) => s.contactGroups);
  const largeDeformation = useModelStore((s) => s.largeDeformation);
  const setLargeDeformation = useModelStore((s) => s.setLargeDeformation);
  const loadIncrements = useModelStore((s) => s.loadIncrements);
  const setLoadIncrements = useModelStore((s) => s.setLoadIncrements);
  const generalContact = useModelStore((s) => s.generalContact);
  // Surface mesh + CAD face ids drive auto-shell idealisation of thin bodies
  // in the worker's coupled solve.
  const surfaceTriangles = useModelStore((s) => s.surfaceTriangles);
  const surfaceFaceIds = useModelStore((s) => s.surfaceFaceIds);
  const [error, setError] = useState<FailureNotice | null>(null);
  const text = useT(solveMessages);
  const { logs, startRun, finishRun, failRun, dropRun } =
    useWorkerLogs("solve");

  const interfaces = useModelStore((s) => s.interfaces);
  const meshSuppressedIds = useModelStore((s) => s.meshSuppressedIds);
  const meshRemovedInterfaceIds = useModelStore(
    (s) => s.meshRemovedInterfaceIds,
  );
  const model = {
    nodes,
    elements,
    materials,
    properties,
    constraints,
    loads,
    surfaceLoads,
    bcGroups,
    loadGroups,
    planeMesh,
    temperature,
    acceleration,
    elementOrder,
    solverMethod,
    tieGroups,
    couplingGroups,
    contactGroups,
    generalContact,
    largeDeformation,
    loadIncrements,
    surfaceTriangles,
    surfaceFaceIds,
    interfaces,
    meshSuppressedIds,
    meshRemovedInterfaceIds,
  };
  const solveNodes = useMeshNodeCount();
  const plane = usePlaneSolveInput();
  const routed = staticRoute(model, plane);
  const { solveModel, choice, refusal } = routed;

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
  const quadraticAction: CheckAction = {
    label: text.useQuadratic,
    run: () => setElementOrder(2),
    disabled: settingsLocked,
  };
  const { checks, allOk } = staticChecks(
    model,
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
    let payload: SolvePayload;
    try {
      payload = solvePayload(model);
    } catch (err) {
      // A 2D model's group that cannot act in the plane (lib/planeLoads); the
      // panel names it before the solve, so this is the same refusal.
      endRun(runId);
      dropRun();
      if (!(err instanceof Error)) throw err;
      setError(failureNotice(classifyFailure(err), err.message));
      return;
    }
    solveStatic(model, payload, routed, () => runIsActive(runId))
      .then((result) => {
        setResult(result);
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
