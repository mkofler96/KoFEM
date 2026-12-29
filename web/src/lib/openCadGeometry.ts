// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing a CAD file into the store: the import buttons (hooks/useGeometry)
// and the command line (headless/main).

import { clearWorkerLogs } from "../hooks/useWorkerLogs";
import type { GeometryFormat, StepTessellation } from "../store/geometrySlice";
import { useModelStore } from "../store/modelStore";
import { sendToWorker } from "../workers/sharedWorker";
import type { CadFaceProperties } from "./cadFaceProperties";
import { WorkerResetError } from "./workerError";

/** What the engine finds in a CAD file. */
export interface CadGeometry {
  bytes: Uint8Array<ArrayBuffer>;
  format: GeometryFormat;
  surface: Required<StepTessellation>;
  bodyCount: number;
  cadFaces: CadFaceProperties[];
}

/** Null when there is no geometry in the file. */
export async function readCadGeometry(
  bytes: Uint8Array<ArrayBuffer>,
  format: GeometryFormat,
): Promise<CadGeometry | null> {
  const { bodyCount, cadFaces, ...surface } = await sendToWorker<
    Required<StepTessellation> & {
      bodyCount: number;
      cadFaces: CadFaceProperties[];
    }
  >("parse_step", { bytes, format }, "geometry");
  if (surface.points.length === 0) return null;
  return { bytes, format, surface, bodyCount, cadFaces };
}

/** Makes it a new model, one solid body for each of its solids. */
export function putCadGeometry(geometry: CadGeometry, name: string): void {
  const { bytes, format, surface, bodyCount, cadFaces } = geometry;
  const { points, triangles, bodyIds, faceIds } = surface;
  const store = useModelStore.getState();
  // Retain the raw bytes + format so the geometry can be reloaded for a
  // re-mesh (the worker is reset after each mesh and loses the shape).
  store.setStepBytes(bytes, cadFaces);
  store.setGeometryFormat(format);
  store.setStepSurface({ points, triangles, bodyIds, faceIds });
  store.setModelName(name);
  // A new part is a new model: the previous one's logs no longer apply.
  clearWorkerLogs();
  // One property per body (#353), all solid until the user says otherwise.
  store.setBodies(bodyCount);
}

/** Opens the file as a new model. False when there is no geometry in it. An
 *  import no longer `wanted` ends with a WorkerResetError. */
export async function openCadGeometry(
  bytes: Uint8Array<ArrayBuffer>,
  format: GeometryFormat,
  name: string,
  wanted: () => boolean,
): Promise<boolean> {
  const geometry = await readCadGeometry(bytes, format);
  if (!wanted()) throw new WorkerResetError();
  if (geometry === null) return false;
  putCadGeometry(geometry, name);
  return true;
}
