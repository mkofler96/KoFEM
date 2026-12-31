// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing a CAD file into the store: the import buttons (hooks/useGeometry)
// and the command line (headless/main).

import { clearWorkerLogs } from "../hooks/useWorkerLogs";
import type { GeometryFormat, OpenSurface } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { sendToWorker } from "../workers/sharedWorker";
import type { CadFaceProperties } from "./cadFaceProperties";
import { WorkerResetError } from "./workerError";

/** Opens the file as a new model, one solid body for each of its solids. False
 *  when there is no geometry in it. An import no longer `wanted` ends with a
 *  WorkerResetError. */
export async function openCadGeometry(
  bytes: Uint8Array<ArrayBuffer>,
  format: GeometryFormat,
  name: string,
  wanted: () => boolean,
): Promise<boolean> {
  const {
    points,
    triangles,
    bodyIds,
    faceIds,
    openSurface,
    bodyCount,
    cadFaces,
  } = await sendToWorker<{
    points: [number, number, number][];
    triangles: [number, number, number][];
    bodyIds: number[];
    faceIds: number[];
    openSurface: OpenSurface | null;
    bodyCount: number;
    cadFaces: CadFaceProperties[];
  }>("parse_step", { bytes, format }, "geometry");
  if (!wanted()) throw new WorkerResetError();
  if (points.length === 0) return false;
  const store = useModelStore.getState();
  // Retain the raw bytes + format so the geometry can be reloaded for a
  // re-mesh (the worker is reset after each mesh and loses the shape).
  store.setStepBytes(bytes, cadFaces);
  store.setGeometryFormat(format);
  store.setStepSurface({
    points,
    triangles,
    bodyIds,
    faceIds,
    openSurface,
  });
  store.setModelName(name);
  // A new part is a new model: the previous one's logs no longer apply.
  clearWorkerLogs();
  // One property per body (#353), all solid until the user says otherwise.
  store.setBodies(bodyCount);
  return true;
}
