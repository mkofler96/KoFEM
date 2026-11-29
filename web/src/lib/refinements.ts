// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mesh refinements (KOF-517): the element sizes the user set on faces
// (faceSizes, KOF-394) and on bodies or regions (a CAD solid's
// maxElementSize, KOF-257), listed together as the Mesh panel and the model
// tree show them.

import type { FaceSize, Property } from "../store/geometrySlice";
import { solidsWithOwnSize } from "./regions";
import { faceRefinementKey } from "./faceSizes";

export type Refinement =
  | { kind: "face"; key: number; faceIds: number[]; size: string }
  | { kind: "body"; solidId: number; size: string };

// Face refinements first, in the order they were made, then the solids with a
// size of their own, by id (the sizes meshing applies, lib/regions).
export function listRefinements(
  faceSizes: FaceSize[],
  properties: Property[],
): Refinement[] {
  const faces = faceSizes.map((entry): Refinement => ({
    kind: "face",
    key: faceRefinementKey(entry),
    faceIds: entry.faceIds,
    size: entry.size,
  }));
  const bodies = solidsWithOwnSize(properties).flatMap((p): Refinement[] =>
    p.maxElementSize === undefined
      ? []
      : [{ kind: "body", solidId: p.id, size: p.maxElementSize }],
  );
  return [...faces, ...bodies];
}
