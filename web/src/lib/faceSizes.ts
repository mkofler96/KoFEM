// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Element sizes on selected CAD faces (KOF-394). The user picks faces in the
// Mesh step and gives them a size; Netgen meshes each face at its size and
// grades the volume out to the body size. Face ids are the engine's 1-based
// CAD face indices, the ids the tessellation and the mesh report.

import { parseDecimal } from "../i18n/numbers";
import type { FaceSize } from "../store/geometrySlice";
import { intlTag, tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";

// A face has one size: picking it again moves it to the new one.
export function assignFaceSize(
  entries: FaceSize[],
  faceIds: number[],
  size: string,
): FaceSize[] {
  if (faceIds.length === 0) throw new Error(tr(meshMessages).noFacePicked);
  const picked = new Set(faceIds);
  const kept = entries
    .map((e) => ({ ...e, faceIds: e.faceIds.filter((id) => !picked.has(id)) }))
    .filter((e) => e.faceIds.length > 0);
  return [...kept, { faceIds: [...picked].sort((a, b) => a - b), size }];
}

// A face refinement (KOF-517) is one entry, named by its lowest face id: a face
// belongs to one entry only, so no two entries share the key.
export function faceRefinementKey(entry: FaceSize): number {
  return Math.min(...entry.faceIds);
}

function refinementIndex(entries: FaceSize[], key: number): number {
  const index = entries.findIndex((e) => faceRefinementKey(e) === key);
  if (index < 0) throw new Error(tr(meshMessages).noRefinement(key));
  return index;
}

// Save the faces and size of a refinement: a new one when `key` is null,
// otherwise in place of the refinement `key` names.
export function saveFaceRefinement(
  entries: FaceSize[],
  key: number | null,
  faceIds: number[],
  size: string,
): FaceSize[] {
  const rest = key === null ? entries : removeFaceRefinement(entries, key);
  return assignFaceSize(rest, faceIds, size);
}

export function removeFaceRefinement(
  entries: FaceSize[],
  key: number,
): FaceSize[] {
  const index = refinementIndex(entries, key);
  return entries.filter((_, i) => i !== index);
}

export function faceListLabel(faceIds: number[]): string {
  return tr(meshMessages).faceList(faceIds.length, faceIds.join(", "));
}

// Netgen applies the min element size everywhere, so a face size below it
// could not hold.
export function parseFaceSizes(
  entries: FaceSize[],
  min: number,
): Record<number, number> {
  const faces: Record<number, number> = {};
  for (const entry of entries) {
    const size = parseFaceSize(entry.size);
    if (size === null)
      throw new Error(tr(meshMessages).faceSizeInvalid(entry.size.trim()));
    if (min > size)
      throw new Error(
        tr(meshMessages).minExceedsFaceSize(
          min,
          faceListLabel(entry.faceIds),
          size,
        ),
      );
    for (const id of entry.faceIds) faces[id] = size;
  }
  return faces;
}

/** A face size as typed, or null for text that is not one. */
export function parseFaceSize(typed: string): number | null {
  const size = parseDecimal(typed, intlTag());
  return !Number.isFinite(size) || size <= 0 ? null : size;
}

// Text that is not a number never matches: meshing rejects it with its own
// message.
export function faceSizesMatch(
  entries: FaceSize[],
  meshed: Record<number, number>,
): boolean {
  const typed = new Map<number, number>();
  for (const entry of entries)
    for (const id of entry.faceIds) typed.set(id, Number(entry.size.trim()));
  const sized = Object.entries(meshed);
  return (
    typed.size === sized.length &&
    sized.every(([id, size]) => typed.get(Number(id)) === size)
  );
}
