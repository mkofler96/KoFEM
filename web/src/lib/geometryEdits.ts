// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The edits that make the open geometry of a CAD file. An analysis is saved
// with them: its faces are numbered as after the last one, and the CAD file
// kept beside it has none of them (lib/geometryEditRequests repeats them).

import type { Vec3 } from "./cadFaceProperties";
import { list, record } from "./checkedValues";

const TYPES = [
  "split_geometry",
  "boolean_geometry",
  "repair_hinges",
  "split_cone_tips",
  "repair_faces",
  "close_gaps",
] as const;

/** One edit: the worker's request, and what goes with the file. */
export interface GeometryEdit {
  type: (typeof TYPES)[number];
  edit: Record<string, unknown>;
}

export type SplitAxis = "x" | "y" | "z";

const AXIS_NORMAL: Record<SplitAxis, Vec3> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

// The cut as the engine takes it: an axis-aligned plane `axis = position`.
export function splitPlane(
  axis: SplitAxis,
  position: number,
): { origin: Vec3; normal: Vec3 } {
  const normal = AXIS_NORMAL[axis];
  return {
    origin: [normal[0] * position, normal[1] * position, normal[2] * position],
    normal,
  };
}

/** As an analysis file has them. */
export const readEdits = (value: unknown): GeometryEdit[] =>
  list(value, "the geometry's edits", (each) => {
    const sent = record(each, "a geometry edit");
    const type = TYPES.find((known) => known === sent.type);
    if (type === undefined)
      throw new Error(
        `this KoFEM has no geometry edit ${JSON.stringify(sent.type)}`,
      );
    return { type, edit: record(sent.edit, `the edit ${type}`) };
  });
