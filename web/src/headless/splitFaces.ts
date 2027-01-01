// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Makes a study's splits on the open part, with the app's split tool, so what
// is saved has its faces as the app would have cut them.

import { resolveFaceAt, type FacedSurface } from "../lib/faceAtPoint";
import { requestEdit, type SplitReply } from "../lib/geometryEditRequests";
import type { GeometryEdit } from "../lib/geometryEdits";
import type { StudySplit } from "../lib/study/read";
import { useModelStore } from "../store/modelStore";

const store = () => useModelStore.getState();

function openSurface(): FacedSurface {
  const { stepSurface } = store();
  if (!stepSurface?.faceIds)
    throw new Error("the geometry does not name its CAD faces");
  const { points, triangles, faceIds } = stepSurface;
  return { points, triangles, faceIds };
}

async function make({ faces, plane }: StudySplit): Promise<number[]> {
  const { stepBytes, geometryFormat, applyGeometryEdit, cadFaces } = store();
  if (!stepBytes || !cadFaces) throw new Error("there is no CAD file to cut");
  const surface = openSurface();
  const faceIds = faces.map((at) => resolveFaceAt(surface, at));
  if (new Set(faceIds).size < faceIds.length)
    throw new Error("two of its points are on the same face");
  const edit: GeometryEdit = {
    type: "split_geometry",
    edit: { split: { mode: "faces", ...plane, faceIds } },
  };
  const reply = await requestEdit<SplitReply>(
    { bytes: stepBytes, format: geometryFormat },
    edit,
  );
  const untouched = faceIds.find((face) => reply.faceSources.includes(face));
  if (untouched !== undefined)
    throw new Error(`its plane does not cut face ${untouched}`);
  const { points, triangles, bodyIds, openSurface: open } = reply;
  applyGeometryEdit(
    edit,
    reply.bytes,
    reply.cadFaces,
    { points, triangles, bodyIds, faceIds: reply.faceIds, openSurface: open },
    reply.bodyCount,
    reply.bodySources,
    "regions",
    reply.faceSources,
  );
  return faceIds;
}

/** Each split finds its faces as the ones before it left them; answers with
 *  the faces each one cut. */
export async function splitFaces(splits: StudySplit[]): Promise<number[][]> {
  const cut: number[][] = [];
  for (const split of splits)
    try {
      cut.push(await make(split));
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(`the split "${split.name}" cannot be made: ${why}`, {
        cause: err,
      });
    }
  return cut;
}
