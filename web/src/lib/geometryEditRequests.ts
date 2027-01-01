// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Asking the engine for an edit of a CAD file, in the app, in a job and when
// an analysis is opened beside its file again.

import type { GeometryFormat, StepTessellation } from "../store/geometrySlice";
import { sendToWorker } from "../workers/sharedWorker";
import type { CadFaceProperties } from "./cadFaceProperties";
import type { GeometryEdit } from "./geometryEdits";

export interface CadSource {
  bytes: Uint8Array;
  format: GeometryFormat;
}

export type EditReply = Required<StepTessellation> & {
  bytes: Uint8Array;
  bodyCount: number;
  cadFaces: CadFaceProperties[];
};

export type SplitReply = EditReply & {
  bodySources: number[];
  faceSources: number[];
};

export const requestEdit = <Reply extends EditReply = EditReply>(
  { bytes, format }: CadSource,
  { type, edit }: GeometryEdit,
): Promise<Reply> =>
  sendToWorker<Reply>(type, { bytes, format, ...edit }, "geometry");

/** The file and its CAD faces after the edits, each numbered as it was when
 *  they were first made. */
export async function repeatEdits(
  source: CadSource,
  edits: GeometryEdit[],
): Promise<{ source: CadSource; cadFaces: CadFaceProperties[] }> {
  let { cadFaces } = await sendToWorker<{ cadFaces: CadFaceProperties[] }>(
    "parse_step",
    { ...source },
    "geometry",
  );
  let edited = source;
  for (const edit of edits) {
    const reply = await requestEdit(edited, edit);
    // The engine writes every edit as STEP.
    edited = { bytes: reply.bytes, format: "step" };
    cadFaces = reply.cadFaces;
  }
  return { source: edited, cadFaces };
}
