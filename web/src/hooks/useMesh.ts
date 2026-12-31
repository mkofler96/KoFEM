// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useMemo, useState } from "react";
import { interfaceSplitRefusal } from "../lib/interfaceSplit";
import { useModelStore } from "../store/modelStore";
import { selectRunning } from "../store/runSlice";
import { isCadBody, type MeshSizes } from "../store/geometrySlice";
import {
  applyVolumeMesh,
  parseMeshSizes,
  runPlaneMesh,
  runVolumeMesh,
} from "../lib/volumeMesh";
import { planeMeshTarget } from "../lib/planeModel";
import { WorkerResetError } from "../lib/workerError";
import { useWorkerLogs } from "./useWorkerLogs";
import {
  estimateSizes,
  LARGE_MESH_ELEMENTS,
  packTessellation,
} from "../lib/meshEstimate";
import { estimateOffThread, knownEstimate } from "../workers/estimateClient";
import { cancelRun } from "../workers/cancelRun";
import {
  categorizeError,
  modelType,
  startTimer,
  track,
  workflowParams,
  type AnalyticsEvents,
  type DurationBucket,
  type ErrorCategory,
  type ModelType,
} from "../lib/analytics";
import { meshDefect, repairOffered } from "../lib/geometryDefect";
import { tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";

// Volume meshing: the meshing-in-flight and log state, and the worker's
// volume_mesh protocol (including the mandatory worker reset after Netgen
// runs). The element sizes live in the store, so the settings survive leaving
// the Mesh entry and can be compared with the sizes of the current mesh.
export type MeshEstimate =
  { kind: "elements"; elements: number } | { kind: "failed"; reason: string };

// How long typing must pause before the estimate is asked for: it can take a
// second on a detailed part, and the sizes typed on the way are not meant.
const ESTIMATE_PAUSE_MS = 250;

const NO_DEFECT = { defect: "none", repair_offered: "no" } as const;

export function useMesh() {
  const stepSurface = useModelStore((s) => s.stepSurface);
  const stepBytes = useModelStore((s) => s.stepBytes);
  const geometryFormat = useModelStore((s) => s.geometryFormat);
  const isMeshing = useModelStore(selectRunning("mesh"));
  const setMeshOverlaps = useModelStore((s) => s.setMeshOverlaps);
  const applyMeshResult = useModelStore((s) => s.applyMeshResult);
  const properties = useModelStore((s) => s.properties);
  const interfaces = useModelStore((s) => s.interfaces);
  const faceSizes = useModelStore((s) => s.faceSizes);
  const elementOrder = useModelStore((s) => s.elementOrder);
  const setElementOrder = useModelStore((s) => s.setElementOrder);
  const applyPlaneMesh = useModelStore((s) => s.applyPlaneMesh);

  // Typed text (see GeometrySlice.maxElementSize), validated when meshing
  // starts. The min size floors curvature-driven refinement; 0 lets Netgen
  // refine fillets without limit, which can produce >10x more elements than the
  // max size suggests.
  const maxElementSize = useModelStore((s) => s.maxElementSize);
  const setMaxElementSize = useModelStore((s) => s.setMaxElementSize);
  const minElementSize = useModelStore((s) => s.minElementSize);
  const setMinElementSize = useModelStore((s) => s.setMinElementSize);
  const [meshError, setMeshError] = useState<string | null>(null);
  const [largeMesh, setLargeMesh] = useState<{
    sizes: MeshSizes;
    elements: number;
  } | null>(null);
  const { logs, startRun, finishRun, failRun, dropRun } = useWorkerLogs("mesh");

  // stepSurface is replaced wholesale when the geometry changes. Null for a
  // tessellation that cannot be estimated (packTessellation).
  const tessellation = useMemo(
    () => (stepSurface ? packTessellation(stepSurface) : null),
    [stepSurface],
  );
  // Null until the sizes typed are sizes and the estimate worker answered;
  // the last answer stays while the next is worked out.
  const [estimate, setEstimate] = useState<MeshEstimate | null>(null);
  useEffect(() => {
    const sizes =
      tessellation === null
        ? null
        : estimateSizes(maxElementSize, minElementSize, properties, faceSizes);
    if (tessellation === null || sizes === null) {
      setEstimate(null);
      return;
    }
    const known = knownEstimate(tessellation, properties, sizes);
    if (known !== undefined) {
      setEstimate({ kind: "elements", elements: known });
      return;
    }
    let live = true;
    const pause = setTimeout(() => {
      estimateOffThread(tessellation, properties, sizes).then(
        (elements) => live && setEstimate({ kind: "elements", elements }),
        (err: unknown) =>
          live &&
          setEstimate({
            kind: "failed",
            reason: err instanceof Error ? err.message : String(err),
          }),
      );
    }, ESTIMATE_PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(pause);
    };
  }, [tessellation, maxElementSize, minElementSize, properties, faceSizes]);

  // What the user asked to mesh; the result's element types say the same once
  // there is a result.
  const shellBodies = properties.filter(
    (p) => isCadBody(p) && p.discretization === "shell" && !p.suppressed,
  ).length;
  const activeBodies = properties.filter(
    (p) => isCadBody(p) && !p.suppressed,
  ).length;
  const target = planeMeshTarget(properties);
  const requestedModelType: ModelType =
    target.kind !== "volume"
      ? "plane"
      : shellBodies === 0
        ? "solid"
        : shellBodies === activeBodies
          ? "shell"
          : "mixed";

  function rejectInput(message: string) {
    setMeshError(message);
    trackMeshFailed("invalid_input", "lt_1s", NO_DEFECT);
  }
  function trackMeshFailed(
    error_category: ErrorCategory,
    duration_bucket: DurationBucket,
    found: Pick<AnalyticsEvents["mesh_failed"], "defect" | "repair_offered">,
  ) {
    track("mesh_failed", {
      ...workflowParams(),
      model_type: requestedModelType,
      duration_bucket,
      error_category,
      ...found,
    });
  }

  async function meshVolume() {
    if (!stepSurface) {
      rejectInput(tr(meshMessages).noGeometryToMesh);
      return;
    }
    if (!stepBytes) {
      rejectInput(tr(meshMessages).noStepFile);
      return;
    }

    let sizes: MeshSizes;
    try {
      sizes = parseMeshSizes(
        maxElementSize,
        minElementSize,
        properties,
        faceSizes,
      );
    } catch (err) {
      rejectInput(err instanceof Error ? err.message : String(err));
      return;
    }

    // A 2D model is refused before meshing when its bodies make no model or
    // a body lacks its basis or thickness (lib/planeModel).
    if (target.kind === "refused") {
      rejectInput(target.message);
      return;
    }
    // A removed interface opens only between solid bodies (lib/interfaceSplit).
    const splitRefusal = interfaceSplitRefusal(interfaces, properties);
    if (splitRefusal !== null) {
      rejectInput(splitRefusal);
      return;
    }

    if (tessellation !== null) {
      let elements: number;
      try {
        elements = await estimateOffThread(tessellation, properties, sizes);
      } catch (err) {
        rejectInput(err instanceof Error ? err.message : String(err));
        return;
      }
      if (elements > LARGE_MESH_ELEMENTS) {
        setLargeMesh({ sizes, elements });
        return;
      }
    }
    await runMesh(stepBytes, sizes);
  }

  async function answerLargeMesh(meshAnyway: boolean) {
    setLargeMesh(null);
    if (meshAnyway && largeMesh !== null && stepBytes !== null)
      await runMesh(stepBytes, largeMesh.sizes);
  }

  async function runMesh(stepBytes: Uint8Array, sizes: MeshSizes) {
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const run = beginRun("mesh");
    if (run === null) return;
    setMeshError(null);
    startRun();
    const elapsed = startTimer();
    try {
      if (target.kind === "plane") {
        const mesh = await runPlaneMesh({
          stepBytes,
          geometryFormat,
          properties,
          bodies: target.bodies.map((body) => {
            if (!body.planeBasis)
              throw new Error(`Body ${body.id} has no 2D basis to mesh`);
            return { body: body.id, basis: body.planeBasis.basis };
          }),
          sizes,
          log: "mesh",
        });
        if (!runIsActive(run)) throw new WorkerResetError();
        setMeshOverlaps([]);
        applyPlaneMesh(mesh, sizes);
        finishRun();
        track("mesh_completed", {
          ...workflowParams(),
          model_type: "plane",
          duration_bucket: elapsed(),
        });
        return;
      }
      const reply = await runVolumeMesh({
        stepBytes,
        geometryFormat,
        properties,
        interfaces,
        sizes,
        log: "mesh",
      });
      if (!runIsActive(run)) throw new WorkerResetError();
      if (reply.kind === "overlaps") {
        failRun();
        setMeshOverlaps(reply.overlaps);
        trackMeshFailed("geometry_defect", elapsed(), {
          defect: meshDefect(reply.overlaps),
          repair_offered: repairOffered(reply.overlaps, minElementSize),
        });
        return;
      }
      setMeshOverlaps([]);
      const { mesh } = reply;
      applyVolumeMesh(applyMeshResult, mesh, sizes);
      finishRun();
      track("mesh_completed", {
        ...workflowParams(),
        model_type: modelType(mesh.elements),
        duration_bucket: elapsed(),
      });
    } catch (err) {
      if (!runIsActive(run)) {
        trackMeshFailed("cancelled", elapsed(), NO_DEFECT);
        return;
      }
      console.error("[meshing] volume mesh failed:", err);
      failRun();
      setMeshOverlaps([]);
      const detail = err instanceof Error ? err.message : String(err);
      setMeshError(tr(meshMessages).volumeMeshFailed(detail));
      trackMeshFailed(categorizeError(err), elapsed(), NO_DEFECT);
    } finally {
      endRun(run);
    }
  }

  function cancelMesh() {
    cancelRun("mesh");
    dropRun();
  }

  return {
    stepSurface,
    isMeshing,
    elementOrder,
    setElementOrder,
    maxElementSize,
    setMaxElementSize,
    minElementSize,
    setMinElementSize,
    estimate,
    meshError,
    setMeshError,
    logs,
    meshVolume,
    cancelMesh,
    largeMeshElements: largeMesh === null ? null : largeMesh.elements,
    answerLargeMesh,
  };
}
