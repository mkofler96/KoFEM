// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tie slice: bonded connections between two picked surfaces (see lib/tie.ts).
// A tie has no derived flat array: the weld or constraints it describes are
// applied at solve time, and drawn from the same definition in the viewport
// (useTiePairs).

import type { SliceCreator } from "./modelStore";
import { invalidateResults } from "./invalidateResults";
import { tr } from "../i18n/useLocale";
import { namesMessages } from "../i18n/messages/names";
import type { TieDefinition, TieExtent, TieMethod } from "../lib/tie";
import { faceEntry, validGroupName, type BcFaceEntry } from "./boundaryGroups";

// A bonded tie between two picked surfaces — the connector condition that
// replaced the model-wide "tie distance" (see lib/tie.ts). `extent` says whether
// the whole selected surface is coupled or only the part of it within
// `searchDistance` of the other side, `method` how the two are joined.
export interface TieGroup extends TieDefinition {
  id: number;
  name: string; // e.g. "Tie1"
  facesA: BcFaceEntry[];
  facesB: BcFaceEntry[];
  extent: TieExtent;
  searchDistance: number;
  method: TieMethod;
}

// How a new connection joins its surfaces unless the user chooses otherwise:
// by constraint, which keeps the geometry (see lib/tie.ts).
export const DEFAULT_TIE_METHOD: TieMethod = "mpc";

// Which surface of a tie a pick session is currently filling.
export type TieSide = "a" | "b";

// Default search distance (mm) offered for a region tie. A contact patch is a
// property of the assembly, so there is no right number — this is only the
// starting value in the form, which the user edits before applying.
export const DEFAULT_TIE_DISTANCE = 0.5;

// The face list of one side of a tie.
export function tieFaces(group: TieGroup, side: TieSide): BcFaceEntry[] {
  return side === "a" ? group.facesA : group.facesB;
}

export interface TieSlice {
  tieGroups: TieGroup[];
  nextTieGroupId: number;

  createTieGroup(
    facesA: Omit<BcFaceEntry, "id">[],
    facesB: Omit<BcFaceEntry, "id">[],
    extent: TieExtent,
    searchDistance: number,
    method: TieMethod,
  ): void;
  addFaceToTieGroup(
    groupId: number,
    side: TieSide,
    face: Omit<BcFaceEntry, "id">,
  ): void;
  updateTieGroup(
    id: number,
    extent: TieExtent,
    searchDistance: number,
    method: TieMethod,
  ): void;
  removeFaceFromTieGroup(groupId: number, side: TieSide, faceId: number): void;
  deleteTieGroup(id: number): void;
  renameTieGroup(id: number, name: string): void;
  clearTies(): void;
}

export const createTieSlice: SliceCreator<TieSlice> = (set) => ({
  tieGroups: [],
  nextTieGroupId: 1,

  createTieGroup: (
    facesA: Omit<BcFaceEntry, "id">[],
    facesB: Omit<BcFaceEntry, "id">[],
    extent: TieExtent,
    searchDistance: number,
    method: TieMethod,
  ) =>
    set((s) => {
      const entries = (faces: Omit<BcFaceEntry, "id">[]) =>
        faces.map((face) => faceEntry(face, () => s.nextFaceEntryId++));
      s.tieGroups.push({
        id: s.nextTieGroupId,
        name: tr(namesMessages).tie(s.nextTieGroupId),
        facesA: entries(facesA),
        facesB: entries(facesB),
        extent,
        searchDistance,
        method,
      });
      s.nextTieGroupId++;
      invalidateResults(s);
    }),

  addFaceToTieGroup: (
    groupId: number,
    side: TieSide,
    face: Omit<BcFaceEntry, "id">,
  ) =>
    set((s) => {
      const group = s.tieGroups.find((tie) => tie.id === groupId);
      if (!group) return;
      tieFaces(group, side).push(faceEntry(face, () => s.nextFaceEntryId++));
      invalidateResults(s);
    }),

  updateTieGroup: (
    id: number,
    extent: TieExtent,
    searchDistance: number,
    method: TieMethod,
  ) =>
    set((s) => {
      const group = s.tieGroups.find((tie) => tie.id === id);
      if (!group) return;
      group.extent = extent;
      group.searchDistance = searchDistance;
      group.method = method;
      invalidateResults(s);
    }),

  // Removing the last face of a side leaves a connection with nothing to tie
  // to, so the whole connection goes — mirroring how a BC group disappears with
  // its last face.
  removeFaceFromTieGroup: (groupId: number, side: TieSide, faceId: number) =>
    set((s) => {
      const group = s.tieGroups.find((tie) => tie.id === groupId);
      if (!group) return;
      const kept = tieFaces(group, side).filter((face) => face.id !== faceId);
      if (side === "a") group.facesA = kept;
      else group.facesB = kept;
      if (kept.length === 0)
        s.tieGroups = s.tieGroups.filter((tie) => tie.id !== groupId);
      invalidateResults(s);
    }),

  // A name is not physics: the connection and the result stand.
  renameTieGroup: (id: number, name: string) => {
    const valid = validGroupName(name);
    set((s) => {
      const group = s.tieGroups.find((g) => g.id === id);
      if (!group) return;
      group.name = valid;
    });
  },

  deleteTieGroup: (id: number) =>
    set((s) => {
      s.tieGroups = s.tieGroups.filter((tie) => tie.id !== id);
      invalidateResults(s);
    }),

  clearTies: () =>
    set((s) => {
      s.tieGroups = [];
      invalidateResults(s);
    }),
});
