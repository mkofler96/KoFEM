// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import type { MeshOverlap } from "../wasm/pkg/kofem_wasm";
import { applyVolumeMesh, parseMeshSizes, runVolumeMesh } from "./volumeMesh";

/** Meshes the open geometry at the sizes the store has. Answers with the
 *  overlaps that kept the surface from being meshed, or null. A mesh no longer
 *  `wanted` is dropped. */
export async function meshOpenModel(
  wanted: () => boolean,
): Promise<MeshOverlap[] | null> {
  const model = useModelStore.getState();
  const { stepBytes, geometryFormat, properties, interfaces } = model;
  if (stepBytes === null) throw new Error("the part has no STEP file");
  const sizes = parseMeshSizes(
    model.maxElementSize,
    model.minElementSize,
    properties,
    model.faceSizes,
  );
  const reply = await runVolumeMesh({
    stepBytes,
    geometryFormat,
    properties,
    interfaces,
    sizes,
    log: "mesh",
  });
  if (reply.kind === "overlaps") return reply.overlaps;
  if (wanted()) applyVolumeMesh(model.applyMeshResult, reply.mesh, sizes);
  return null;
}
