// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What analytics is told about geometry that cannot be meshed (KOF-669).

import type { MeshOverlap } from "../wasm/pkg/kofem_wasm";
import type { OpenSurface } from "../store/geometrySlice";
import type { DefectKind, YesNo } from "./analytics";
import {
  coneTipFaces,
  hingeRepairs,
  repairableUnmeshedFaces,
} from "./meshOverlaps";

const DEFECT_OF_OVERLAP = {
  hinge: "hinge",
  cone: "cone",
  unmeshed: "unmeshed_face",
  surface: "surface_overlap",
  "self-intersection": "self_intersection",
} as const satisfies Record<MeshOverlap["kind"], DefectKind>;

/** Whether the whole part is open or only a body beside closed ones. */
export function openDefect({
  leftOut,
}: OpenSurface): Extract<DefectKind, "open_surface" | "open_body"> {
  return leftOut.length > 0 ? "open_body" : "open_surface";
}

export function meshDefect(overlaps: MeshOverlap[]): DefectKind {
  const [first, ...others] = new Set(
    overlaps.map(({ kind }) => DEFECT_OF_OVERLAP[kind]),
  );
  if (first === undefined)
    throw new Error("meshDefect: the failed mesh reported no overlap");
  return others.length > 0 ? "mixed" : first;
}

/** Whether the Mesh panel offers a repair for any of them. */
export function repairOffered(
  overlaps: MeshOverlap[],
  minElementSize: string,
): YesNo {
  return hingeRepairs(overlaps).length > 0 ||
    coneTipFaces(overlaps).length > 0 ||
    repairableUnmeshedFaces(overlaps, minElementSize).length > 0
    ? "yes"
    : "no";
}
