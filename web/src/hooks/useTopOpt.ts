// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect } from "react";
import { optimizeMessages } from "../i18n/messages/optimize";
import { tr } from "../i18n/useLocale";
import {
  classifyFailure,
  startTimer,
  track,
  trackSolveCompleted,
  workflowParams,
} from "../lib/analytics";
import { recordLoadPathCheck } from "../lib/loadPathCheck";
import { passiveElements } from "../lib/regions";
import type { TopOptSettings } from "../lib/solve/contracts.js";
import { failureNotice, plainNotice } from "../lib/solve/failureAdvice";
import {
  checkTopOptLoadPath,
  runTopOpt,
  topOptChecks,
  topOptPayload,
} from "../lib/solve/topOptCase";
import { lacksLoadPathCheck } from "../lib/topOptConvergence";
import { fullPartSettings } from "../lib/topOptSettings";
import { WorkerResetError } from "../lib/workerError";
import { meshStaleMessage } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { selectRunning } from "../store/runSlice";
import { requireTerms, termsAgreed } from "../store/termsGate";
import { cancelRun } from "../workers/cancelRun";
import { sendToWorker, setProgressCallback } from "../workers/sharedWorker";
import { useCaseModels } from "./useCaseModels";
import { useMeshNodeCount } from "./useMeshStatistics";
import { useWorkerLogs } from "./useWorkerLogs";

export type { FieldErrors } from "../lib/topOptSettings";

// Topology optimization: the run hook mirroring useSolver (KOF-232). The
// pre-flight and the run itself are lib/solve/topOptCase's, which the command
// line shares; this owns the live iteration log stream and the hand-off to
// Results with the density field. While the run is active each
// streamed iteration density lands in `liveDensity` for the viewport (KOF-240).
// Cancelling stops the worker (cancelRun) and keeps the last streamed design,
// marked "Cancelled at iteration N — not converged" (KOF-629).
export function useTopOpt() {
  const { model, cases } = useCaseModels();
  const { elements, properties } = model;
  const topOpt = useModelStore((s) => s.topOpt);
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
  const { settings, errors, caseChecks, checks, modelOk, allOk } = topOptChecks(
    model,
    cases,
    topOpt,
    meshStale,
    solveNodes,
  );
  const payload = (runSettings: TopOptSettings) =>
    topOptPayload(model, cases, runSettings);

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
    runTopOpt(model, cases, settings)
      .then((design) => {
        if (!runIsActive(run)) throw new WorkerResetError();
        setDensityResult(design);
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
    checkTopOptLoadPath(model, cases, designRun, uncheckedDesign.density)
      .then(({ loadPathBroken, lengthScale }) => {
        if (runIsActive(run))
          recordLoadPathCheck({ loadPathBroken, lengthScale });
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
    loadPathUnchecked: uncheckedDesign !== null,
    checkingLoadPath,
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
