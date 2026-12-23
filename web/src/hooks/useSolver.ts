// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useMeshNodeCount } from "./useMeshStatistics";
import type { ElementStress } from "../lib/stressFields";
import { useEffect, useMemo, useState } from "react";
import { requireTerms } from "../store/termsGate";
import { useModelStore } from "../store/modelStore";
import {
  loadCounts,
  loadsSummary,
  materialCheckLabel,
  meshCheckLabel,
} from "../lib/modelDisplay";
import { sendToWorker } from "../workers/sharedWorker";
import type { Check, CheckAction } from "../lib/preflight";
import { WorkerResetError } from "../lib/workerError";
import { planeSolveModel, solvePayload } from "../lib/solve/payload";
import type { SolveModel, SolvePayload } from "../workers/solverTypes";
import { volumeMeshOf2DRefusal } from "../lib/planeModel";
import type { PlaneResult } from "../lib/planeResult";
import { largeDeformationSetting } from "../lib/solve/largeDeformation";
import {
  modelAmgReason,
  preconditionerName,
  solverChoice,
} from "../lib/solve/amg";
import type { ReactionSummary } from "../lib/solve/reactions";
import type { ContactResult } from "../lib/contact";
import { routeOrRefusal } from "../lib/solve/route";
import {
  thinWallRemedies,
  thinWallWarnings,
  type ThinWallCheck,
  type ThinWallFinding,
  type ThinWallWarning,
} from "../lib/solve/thinWall";
import {
  incompressibleFindings,
  incompressibleMessage,
} from "../lib/solve/incompressible";
import { useWorkerLogs } from "./useWorkerLogs";
import { usePlaneSolveInput } from "./usePlaneSolveInput";
import {
  classifyFailure,
  startTimer,
  track,
  trackSolveCompleted,
  workflowParams,
} from "../lib/analytics";
import {
  meshStaleMessage,
  unconfirmedMaterialBodies,
  unconfirmedMaterialMessage,
} from "../store/geometrySlice";
import { prescribedValueOf } from "../lib/solve/messageDefaults";
import { failureNotice, type FailureNotice } from "../lib/solve/failureAdvice";
import { tr, useT } from "../i18n/useLocale";
import type { SolveRun } from "../store/resultsSlice";
import { solveMessages } from "../i18n/messages/solve";

const NO_THIN_WALLS: ThinWallCheck = { status: "done", findings: [] };

// A pre-flight check of the model on screen. A cancelled run ends the worker
// and every request in it (resetWorker): the check did not fail, so it is
// asked again in the fresh worker while its answer is still `wanted`.
async function sendCheck<T>(
  type: string,
  payload: unknown,
  wanted: () => boolean,
): Promise<T> {
  for (;;) {
    try {
      return await sendToWorker<T>(type, payload, "solve");
    } catch (err) {
      if (!(err instanceof WorkerResetError) || !wanted()) throw err;
    }
  }
}

// The worker's rigid-body check: pending while it waits for the worker
// (KOF-630), then the solve's refusal for a loose body, or null.
type RigidBodyCheck =
  | { status: "pending" }
  | { status: "done"; unheld: string | null }
  | { status: "failed"; reason: string };
const NOTHING_LOOSE: RigidBodyCheck = { status: "done", unheld: null };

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
  const largeDeformationRun = largeDeformationSetting(
    largeDeformation,
    loadIncrements,
  );
  const generalContactRun = useModelStore((s) => s.generalContact);
  // Surface mesh + CAD face ids drive auto-shell idealisation of thin bodies
  // in the worker's coupled solve.
  const surfaceTriangles = useModelStore((s) => s.surfaceTriangles);
  const surfaceFaceIds = useModelStore((s) => s.surfaceFaceIds);
  const [error, setError] = useState<FailureNotice | null>(null);
  const text = useT(solveMessages);
  const { logs, startRun, finishRun, failRun, dropRun } =
    useWorkerLogs("solve");

  // A mesh made before a body was suppressed or restored, or an interface
  // removed, is another assembly than the model.
  const meshStale = useModelStore(meshStaleMessage);
  const solveNodes = useMeshNodeCount();
  const meshOk = nodes.length > 0 && meshStale === null;
  // Every body must resolve to an existing material — a body left pointing at
  // a deleted material would fail in the solver with the same message.
  const materialsExist =
    materials.length > 0 &&
    properties.every((p) => materials.some((m) => m.id === p.materialId));
  // A body the mesh added was offered a material nobody chose (KOF-413).
  const unconfirmedMaterial = unconfirmedMaterialMessage(
    unconfirmedMaterialBodies(properties),
  );
  const matOk = materialsExist && unconfirmedMaterial === null;
  // The supports must hold every body against sliding and spinning (KOF-388):
  // the worker's rigid-body check, below, says which body is loose and how.
  const [rigidBody, setRigidBody] = useState<RigidBodyCheck>(NOTHING_LOOSE);
  const unheld = rigidBody.status === "done" ? rigidBody.unheld : null;
  const plane = usePlaneSolveInput();
  const bcOk =
    (planeMesh === null ? constraints.length > 0 : bcGroups.length > 0) &&
    unheld === null;
  // Force/pressure loads now reach the solver as surface tractions, moments as
  // nodal forces — either kind makes the model loaded.
  const loadOk =
    planeMesh === null
      ? loads.length > 0 || surfaceLoads.length > 0
      : loadGroups.length > 0;
  // A non-zero prescribed displacement drives the deformation on its own, so the
  // model is solvable without an applied load. Without either, the solve returns
  // the trivial zero field, so at least one driving action is still required.
  const prescribedOk = constraints.some((c) => prescribedValueOf(c) !== 0);
  // A temperature change drives the model on its own too (KOF-449).
  const temperatureOk = temperature !== null;
  const drivingOk = loadOk || prescribedOk || temperatureOk;
  // The route the solve will take, or why no path takes this model (a tie or
  // element order the path cannot apply, KOF-353) — the worker refuses it with
  // the same words, so say so before the solve. Only with a mesh: before one
  // there is no model.
  const panelModel: SolveModel | null =
    planeMesh !== null
      ? plane.input === null
        ? null
        : planeSolveModel(plane.input, {
            materials,
            properties,
            temperature,
            tieGroups,
            couplings: couplingGroups,
            contacts: contactGroups,
            generalContact: generalContactRun,
            largeDeformation: largeDeformationRun,
          })
      : nodes.length > 0
        ? {
            kind: "volume",
            nodes,
            elements,
            materials,
            properties,
            constraints,
            loads,
            surfaceLoads,
            temperature,
            elementOrder,
            tieGroups,
            couplings: couplingGroups,
            contacts: contactGroups,
            generalContact: generalContactRun,
            largeDeformation: largeDeformationRun,
          }
        : null;
  const routed = routeOrRefusal(panelModel);
  const route = routed.route;
  // A body made 2D after a volume mesh is solved only once it has its 2D mesh.
  const volumeMeshOf2D =
    planeMesh === null && nodes.length > 0
      ? volumeMeshOf2DRefusal(properties)
      : null;
  const routeRefusal = plane.refusal ?? volumeMeshOf2D ?? routed.routeRefusal;
  const allOk = meshOk && matOk && bcOk && drivingOk && routeRefusal === null;

  // The refusal the solve would make for a loose body, checked in the worker on
  // the model the route solves (KOF-388). Loads do not hold anything, so they
  // are left out and changing one does not re-run the check.
  useEffect(() => {
    let current = true;
    if (
      nodes.length === 0 ||
      constraints.length === 0 ||
      routeRefusal !== null
    ) {
      setRigidBody(NOTHING_LOOSE);
      return;
    }
    // A 2D model is checked on its plane: 2 translations and 1 rotation.
    const checked: SolveModel = plane.input
      ? planeSolveModel(plane.input, { materials, properties })
      : {
          kind: "volume",
          nodes,
          elements,
          materials,
          properties,
          constraints,
          loads: [],
          surfaceLoads: [],
          elementOrder,
          tieGroups,
          couplings: couplingGroups,
          contacts: contactGroups,
          generalContact: generalContactRun,
          // A body marked Shell is checked on its idealisation, found from these.
          surfaceTriangles,
          surfaceFaceIds,
        };
    setRigidBody({ status: "pending" });
    sendCheck<{ message: string | null }>(
      "rigid_body_check",
      checked,
      () => current,
    )
      .then(({ message }) => {
        if (current) setRigidBody({ status: "done", unheld: message });
      })
      .catch((err: Error) => {
        if (!current) return;
        console.error("[rigid-body check] failed:", err.message);
        setRigidBody({ status: "failed", reason: err.message });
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
    generalContactRun,
    surfaceTriangles,
    surfaceFaceIds,
    routeRefusal,
    plane.input,
  ]);

  // Linear tets on a thin wall that bends give too-stiff results (KOF-274).
  // The check reads the solved result (KOF-665), so it is stored with that
  // result: a change that clears the result clears the check with it.
  const thinWallCheck = useModelStore(
    (s) => s.result?.thinWalls ?? NO_THIN_WALLS,
  );

  // The thin-wall warnings name only the remedies the model's routing takes.
  const thinWallNotesOf = (check: ThinWallCheck): ThinWallWarning[] => {
    if (panelModel === null || panelModel.kind !== "volume") return [];
    const bodies =
      check.status === "done"
        ? check.findings.map((finding) => finding.bodyId)
        : [];
    return thinWallWarnings(check, thinWallRemedies(panelModel, bodies));
  };
  const thinWallNotes = thinWallNotesOf(thinWallCheck);

  // The thin-wall check of a solved result; none for a 2D model, which has no
  // walls through its thickness to span, or for quadratic elements.
  async function checkThinWalls(
    displacements: Float64Array,
    wanted: () => boolean,
  ): Promise<ThinWallCheck> {
    if (elementOrder !== 1 || planeMesh !== null) return NO_THIN_WALLS;
    try {
      const { findings } = await sendCheck<{ findings: ThinWallFinding[] }>(
        "thin_wall_check",
        {
          nodes,
          elements,
          properties,
          surfaceTriangles,
          surfaceFaceIds,
          elementOrder,
          materials,
          temperature,
          displacements,
        },
        wanted,
      );
      return { status: "done", findings };
    } catch (err) {
      if (err instanceof WorkerResetError || !(err instanceof Error)) throw err;
      console.error("[thin-wall check] failed:", err.message);
      return { status: "failed" };
    }
  }

  // Linear elements lock on a nearly incompressible material (KOF-400).
  const incompressible = useMemo(
    () =>
      incompressibleFindings({ elements, properties, materials, elementOrder }),
    [elements, properties, materials, elementOrder],
  );

  // The solver choice for the routed model (KOF-561); none without a route.
  const amgReason =
    route !== null && panelModel !== null ? modelAmgReason(panelModel) : null;
  const choice =
    route === null
      ? null
      : solverChoice(solverMethod, route, amgReason, elements);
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
    // What the Solve panel shows now goes with the result into the report. A
    // model no route takes is refused by the worker, so it has no run to keep.
    const run: SolveRun | undefined =
      route === null || choice === null
        ? undefined
        : {
            path: route.path,
            preconditioner: choice.selected.method,
            elementOrder,
            largeDeformation: largeDeformationRun,
            warnings: incompressible.map(incompressibleMessage),
            materials,
            properties,
          };
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const runId = beginRun("solve");
    if (runId === null) return;
    startRun();
    const workflow = workflowParams();
    const elapsed = startTimer();
    track("solve_started", { ...workflow, analysis_type: "static" });
    let payload: SolvePayload;
    try {
      payload = solvePayload({
        nodes,
        elements,
        materials,
        properties,
        constraints,
        loads,
        surfaceLoads,
        temperature,
        elementOrder,
        solverMethod,
        tieGroups,
        couplingGroups,
        contactGroups,
        surfaceTriangles,
        surfaceFaceIds,
        largeDeformation,
        loadIncrements,
        generalContact: generalContactRun,
        bcGroups,
        loadGroups,
        planeMesh,
      });
    } catch (err) {
      // A 2D model's group that cannot act in the plane (lib/planeLoads); the
      // panel names it before the solve, so this is the same refusal.
      endRun(runId);
      dropRun();
      if (!(err instanceof Error)) throw err;
      setError(failureNotice(classifyFailure(err), err.message));
      return;
    }
    // The worker transfers the solver's Float64Array buffers here zero-copy
    // (issue #166) — store them as-is, no per-element copy.
    sendToWorker<{
      displacements: Float64Array;
      vonMises: Float64Array;
      stress: ElementStress;
      rotations?: Float64Array;
      reactions: ReactionSummary | null;
      contact: ContactResult | null;
      plane: PlaneResult | null;
    }>("solve", payload, "solve")
      .then(
        async ({
          displacements,
          vonMises,
          stress,
          rotations,
          reactions,
          contact,
          plane,
        }) => {
          if (!runIsActive(runId)) throw new WorkerResetError();
          const walls = await checkThinWalls(displacements, () =>
            runIsActive(runId),
          );
          if (!runIsActive(runId)) throw new WorkerResetError();
          setResult({
            thinWalls: walls,
            displacements,
            vonMises,
            stress,
            rotations,
            reactions,
            contact,
            plane,
            // The report lists the thin-wall warnings the result raised
            // before the ones the Solve panel showed.
            run:
              run === undefined
                ? undefined
                : {
                    ...run,
                    warnings: [
                      ...thinWallNotesOf(walls).map(({ message, detail }) =>
                        [message, detail]
                          .filter((part) => part !== undefined)
                          .join(" "),
                      ),
                      ...run.warnings,
                    ],
                  },
          });
          finishRun();
          trackSolveCompleted({
            ...workflow,
            analysis_type: "static",
            duration_bucket: elapsed(),
          });
          setMode("results");
        },
      )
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

  const supportsApplied = text.supportsApplied(
    new Set(constraints.map((c) => c.nodeId)).size,
  );
  const supportsRow: Check =
    constraints.length === 0
      ? { ok: false, label: text.noSupport }
      : rigidBody.status === "pending"
        ? { ok: null, label: supportsApplied }
        : rigidBody.status === "failed"
          ? { ok: false, label: text.supportsCheckFailed(rigidBody.reason) }
          : unheld !== null
            ? { ok: false, label: unheld }
            : { ok: bcOk, label: supportsApplied };
  const quadraticAction: CheckAction = {
    label: text.useQuadratic,
    run: () => setElementOrder(2),
    disabled: settingsLocked,
  };
  const checks: Check[] = [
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
          ? text.noMaterial
          : !materialsExist
            ? text.deletedMaterial
            : unconfirmedMaterial !== null
              ? unconfirmedMaterial
              : materialCheckLabel(materials, properties),
    },
    supportsRow,
    {
      ok: drivingOk,
      label: loadOk
        ? loadsSummary(loadCounts(loadGroups, couplingGroups))
        : prescribedOk
          ? text.prescribedDrives
          : temperatureOk
            ? text.temperatureDrives
            : text.nothingDrives,
    },
    ...thinWallNotes.map(({ message, detail, quadratic }): Check => ({
      ok: false,
      label: message,
      detail,
      action: quadratic ? quadraticAction : undefined,
    })),
    ...incompressible.map((f): Check => ({
      ok: false,
      label: incompressibleMessage(f),
    })),
    ...(routeRefusal === null ? [] : [{ ok: false, label: routeRefusal }]),
  ];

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
