// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Contact slice: frictionless contacts between two picked surfaces (see
// lib/contact.ts, KOF-485), and contact between all bodies (KOF-502). A
// picked contact sets only how far its surfaces may slide: the solve finds
// where they touch. Its two surfaces are picked with the same two-sided pick
// session as a tie's (pickSlice).

import type { SliceCreator } from "./modelStore";
import { invalidateResults } from "./invalidateResults";
import { tr } from "../i18n/useLocale";
import { namesMessages } from "../i18n/messages/names";
import {
  isContactLimit,
  type ContactDefinition,
  type GeneralContactSetting,
} from "../lib/contact";
import { faceEntry, validGroupName, type BcFaceEntry } from "./boundaryGroups";
import type { TieSide } from "./tieSlice";

export interface ContactGroup extends ContactDefinition {
  id: number;
  name: string; // e.g. "Contact1"
  facesA: BcFaceEntry[];
  facesB: BcFaceEntry[];
}

// The face list of one side of a contact.
export function contactFaces(
  group: ContactGroup,
  side: TieSide,
): BcFaceEntry[] {
  return side === "a" ? group.facesA : group.facesB;
}

export interface ContactSlice {
  contactGroups: ContactGroup[];
  nextContactGroupId: number;

  createContactGroup(
    facesA: Omit<BcFaceEntry, "id">[],
    facesB: Omit<BcFaceEntry, "id">[],
  ): void;
  addFaceToContactGroup(
    groupId: number,
    side: TieSide,
    face: Omit<BcFaceEntry, "id">,
  ): void;
  removeFaceFromContactGroup(
    groupId: number,
    side: TieSide,
    faceId: number,
  ): void;
  deleteContactGroup(id: number): void;
  renameContactGroup(id: number, name: string): void;
  setContactSliding(id: number, finite: boolean): void;
  // Contact between all bodies (lib/contact): null when the model has none.
  generalContact: GeneralContactSetting | null;
  // Throws for a limit that is neither null nor a positive length.
  setGeneralContact(setting: GeneralContactSetting | null): void;
}

export const createContactSlice: SliceCreator<ContactSlice> = (set) => ({
  contactGroups: [],
  nextContactGroupId: 1,

  createContactGroup: (facesA, facesB) =>
    set((s) => {
      const entries = (faces: Omit<BcFaceEntry, "id">[]) =>
        faces.map((face) => faceEntry(face, () => s.nextFaceEntryId++));
      s.contactGroups.push({
        id: s.nextContactGroupId,
        name: tr(namesMessages).contact(s.nextContactGroupId),
        facesA: entries(facesA),
        facesB: entries(facesB),
        finiteSliding: false,
      });
      s.nextContactGroupId++;
      invalidateResults(s);
    }),

  addFaceToContactGroup: (groupId, side, face) =>
    set((s) => {
      const group = s.contactGroups.find((contact) => contact.id === groupId);
      if (!group) return;
      contactFaces(group, side).push(
        faceEntry(face, () => s.nextFaceEntryId++),
      );
      invalidateResults(s);
    }),

  // A contact needs both surfaces, so removing the last face of a side
  // removes the contact, as a tie goes with its last face.
  removeFaceFromContactGroup: (groupId, side, faceId) =>
    set((s) => {
      const group = s.contactGroups.find((contact) => contact.id === groupId);
      if (!group) return;
      const kept = contactFaces(group, side).filter(
        (face) => face.id !== faceId,
      );
      if (side === "a") group.facesA = kept;
      else group.facesB = kept;
      if (kept.length === 0)
        s.contactGroups = s.contactGroups.filter(
          (contact) => contact.id !== groupId,
        );
      invalidateResults(s);
    }),

  // A name is not physics: the connection and the result stand.
  renameContactGroup: (id: number, name: string) => {
    const valid = validGroupName(name);
    set((s) => {
      const group = s.contactGroups.find((g) => g.id === id);
      if (!group) return;
      group.name = valid;
    });
  },

  deleteContactGroup: (id) =>
    set((s) => {
      s.contactGroups = s.contactGroups.filter((contact) => contact.id !== id);
      invalidateResults(s);
    }),

  setContactSliding: (id, finite) =>
    set((s) => {
      const group = s.contactGroups.find((contact) => contact.id === id);
      if (!group) throw new Error(`no contact ${id}`);
      group.finiteSliding = finite;
      invalidateResults(s);
    }),

  generalContact: null,

  setGeneralContact: (setting) =>
    set((s) => {
      if (
        setting !== null &&
        setting.limit !== null &&
        !isContactLimit(setting.limit)
      )
        throw new Error(
          `the contact search limit must be a positive length, got ${setting.limit}`,
        );
      s.generalContact = setting;
      invalidateResults(s);
    }),
});
