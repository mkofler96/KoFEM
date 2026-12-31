// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Boundary slice: the named BC and load groups (the primary source of truth for
// supports and loads) and the flat constraint/load arrays derived from them for
// the solver. The group model lives in boundaryGroups, the derivation in
// boundaryRebuild; ties, couplings and the face-pick session have their own
// slices (tieSlice, couplingSlice, pickSlice).

import { current, isDraft } from "immer";
import type { MidSurfaceLinks } from "../lib/cadShell";
import { loadsInCase } from "../lib/loadCases";
import type { BodyAcceleration, TemperatureLoad } from "../workers/solverTypes";
import type { SliceCreator } from "./modelStore";
import { invalidateResults } from "./invalidateResults";
import { tr } from "../i18n/useLocale";
import { namesMessages } from "../i18n/messages/names";
import type { Element, Node } from "./geometrySlice";
import type { CouplingGroup } from "./couplingSlice";
import {
  faceEntry,
  summarizeComponents,
  validGroupName,
  type BcFaceEntry,
  type LoadKind,
  type NamedBcGroup,
  type NamedLoadGroup,
} from "./boundaryGroups";
import {
  rebuildConstraints,
  rebuildLoads,
  rebuildSurfaceLoads,
  type Constraint,
  type Load,
  type SurfaceLoad,
} from "./boundaryRebuild";
import {
  NOTHING_WAITS,
  splitWaiting,
  type WaitingGroups,
} from "../lib/waitingGroups";

export interface BoundarySlice {
  // flat arrays derived from bcGroups / loadGroups — used by solver and
  // visualization; the loads are the shown load case's (lib/loadCases)
  constraints: Constraint[];
  loads: Load[];
  // work-equivalent surface tractions (force/pressure groups) handed to the solver
  surfaceLoads: SurfaceLoad[];

  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  // What waits for a suppressed body to be meshed again (KOF-628).
  waitingGroups: WaitingGroups;
  nextBcGroupId: number;
  nextLoadGroupId: number;
  // Shared by every group type (BC, load, tie, coupling), so face entry ids
  // are unique across the whole model.
  nextFaceEntryId: number;

  // BC group actions
  // `values` holds each of `dofs` at its own value, in the same order. Without
  // a `name` the group is numbered. A selection on the reference point of a
  // coupling that waits, waits with it (lib/waitingGroups).
  createBcGroup(
    faces: Omit<BcFaceEntry, "id">[],
    dofs: number[],
    values: number[],
    name?: string,
  ): void;
  addFaceToBcGroup(groupId: number, face: Omit<BcFaceEntry, "id">): void;
  updateBcGroup(id: number, dofs: number[], values: number[]): void;
  // Throws on a blank name (validGroupName).
  renameBcGroup(id: number, name: string): void;
  removeFaceFromBcGroup(groupId: number, faceId: number): void;
  deleteBcGroup(id: number): void;
  clearConstraints(): void;

  // Load group actions
  // `name` and `faces` as for createBcGroup.
  createLoadGroup(
    faces: Omit<BcFaceEntry, "id">[],
    dof: number,
    totalForce: number,
    kind?: LoadKind,
    components?: [number, number, number],
    name?: string,
  ): void;
  addFaceToLoadGroup(groupId: number, face: Omit<BcFaceEntry, "id">): void;
  updateLoadGroup(
    id: number,
    kind: LoadKind,
    totalForce: number,
    components?: [number, number, number],
  ): void;
  // Throws on a blank name (validGroupName).
  renameLoadGroup(id: number, name: string): void;
  removeFaceFromLoadGroup(groupId: number, faceId: number): void;
  deleteLoadGroup(id: number): void;
  clearLoads(): void;

  // A temperature change ΔT (°C) over the whole model, as a formula in x, y,
  // z (mm), from the stress-free state (KOF-449); null for none. The formula
  // is parsed by the Rust module when the model is solved.
  temperature: TemperatureLoad | null;
  // Throws on a blank formula.
  setTemperature(formula: string | null): void;

  // The bodies' own weight and inertia; null for none. A page around KoFEM
  // that knows how the part moves sets it (lib/embed).
  acceleration: BodyAcceleration | null;
  setAcceleration(acceleration: BodyAcceleration | null): void;
}

// Both load arrays of the shown load case, rebuilt together after any change to
// the load groups or the case: a
// group's faces are split between them (rebuildLoads takes the nodal ones,
// rebuildSurfaceLoads the rest), so rebuilding only one would apply part of a
// group twice or not at all.
export function rebuildShownLoads(s: {
  loadGroups: NamedLoadGroup[];
  activeLoadCaseId: number | null;
  nodes: Node[];
  elements: Element[];
  couplingGroups: CouplingGroup[];
  midSurfaceLinks: MidSurfaceLinks | null;
  loads: Load[];
  surfaceLoads: SurfaceLoad[];
}): void {
  // Every face looks at every element. Read through immer's draft, that took
  // seconds per load on a mesh of 200,000.
  const elements = isDraft(s.elements) ? current(s.elements) : s.elements;
  const loadGroups = loadsInCase(s.loadGroups, s.activeLoadCaseId);
  s.loads = rebuildLoads(loadGroups, s.couplingGroups);
  s.surfaceLoads = rebuildSurfaceLoads(
    loadGroups,
    elements,
    s.couplingGroups,
    s.midSurfaceLinks,
  );
}

export const createBoundarySlice: SliceCreator<BoundarySlice> = (set) => ({
  constraints: [],
  loads: [],
  surfaceLoads: [],
  bcGroups: [],
  loadGroups: [],
  waitingGroups: NOTHING_WAITS,
  nextBcGroupId: 1,
  nextLoadGroupId: 1,
  nextFaceEntryId: 1,
  temperature: null,
  acceleration: null,

  setAcceleration: (acceleration) =>
    set((s) => {
      s.acceleration = acceleration;
      invalidateResults(s);
    }),

  setTemperature: (formula) =>
    set((s) => {
      if (formula !== null && formula.trim() === "")
        throw new Error(
          "A temperature change needs a formula, e.g. 20 or 0.1 * x",
        );
      s.temperature = formula === null ? null : { formula: formula.trim() };
      invalidateResults(s);
    }),

  // BC group actions
  createBcGroup: (
    faces: Omit<BcFaceEntry, "id">[],
    dofs: number[],
    values: number[],
    name?: string,
  ) =>
    set((s) => {
      const { live, waiting } = splitWaiting(
        s.nextBcGroupId,
        faces.map((f) => faceEntry(f, () => s.nextFaceEntryId++)),
        s.waitingGroups,
      );
      s.waitingGroups.bcEntries.push(...waiting);
      s.bcGroups.push({
        id: s.nextBcGroupId,
        name:
          name === undefined
            ? tr(namesMessages).support(s.nextBcGroupId)
            : validGroupName(name),
        dofs,
        values,
        faces: live,
      });
      s.nextBcGroupId++;
      s.constraints = rebuildConstraints(s.bcGroups);
      invalidateResults(s);
    }),

  addFaceToBcGroup: (groupId: number, face: Omit<BcFaceEntry, "id">) =>
    set((s) => {
      const group = s.bcGroups.find((g) => g.id === groupId);
      if (!group) return;
      group.faces.push(faceEntry(face, () => s.nextFaceEntryId++));
      s.constraints = rebuildConstraints(s.bcGroups);
      invalidateResults(s);
    }),

  updateBcGroup: (id: number, dofs: number[], values: number[]) =>
    set((s) => {
      const group = s.bcGroups.find((g) => g.id === id);
      if (!group) return;
      group.dofs = dofs;
      group.values = values;
      s.constraints = rebuildConstraints(s.bcGroups);
      invalidateResults(s);
    }),

  // A name is not physics: the constraints and the result stand.
  renameBcGroup: (id: number, name: string) => {
    const valid = validGroupName(name);
    set((s) => {
      const group = s.bcGroups.find((g) => g.id === id);
      if (!group) return;
      group.name = valid;
    });
  },

  removeFaceFromBcGroup: (groupId: number, faceId: number) =>
    set((s) => {
      const group = s.bcGroups.find((g) => g.id === groupId);
      if (!group) return;
      group.faces = group.faces.filter((f) => f.id !== faceId);
      if (group.faces.length === 0)
        s.bcGroups = s.bcGroups.filter((g) => g.id !== groupId);
      s.constraints = rebuildConstraints(s.bcGroups);
      invalidateResults(s);
    }),

  deleteBcGroup: (id: number) =>
    set((s) => {
      s.bcGroups = s.bcGroups.filter((g) => g.id !== id);
      s.constraints = rebuildConstraints(s.bcGroups);
      invalidateResults(s);
    }),

  clearConstraints: () =>
    set((s) => {
      s.bcGroups = [];
      s.constraints = [];
      invalidateResults(s);
    }),

  // Load group actions
  createLoadGroup: (
    faces: Omit<BcFaceEntry, "id">[],
    dofArg: number,
    totalForceArg: number,
    kind: LoadKind = dofArg <= 2 ? "force" : "moment",
    components?: [number, number, number],
    name?: string,
  ) =>
    set((s) => {
      const { live, waiting } = splitWaiting(
        s.nextLoadGroupId,
        faces.map((f) => faceEntry(f, () => s.nextFaceEntryId++)),
        s.waitingGroups,
      );
      s.waitingGroups.loadEntries.push(...waiting);
      // A componentwise force/moment carries its vector in `components` (the
      // source of truth); dof/totalForce are derived as a legacy summary.
      const { dof, totalForce } = components
        ? summarizeComponents(components, kind)
        : { dof: dofArg, totalForce: totalForceArg };
      s.loadGroups.push({
        id: s.nextLoadGroupId,
        name:
          name === undefined
            ? tr(namesMessages).load(s.nextLoadGroupId)
            : validGroupName(name),
        dof,
        totalForce,
        ...(components ? { components } : {}),
        faces: live,
        kind,
        ...(s.activeLoadCaseId === null
          ? {}
          : { loadCaseIds: [s.activeLoadCaseId] }),
      });
      s.nextLoadGroupId++;
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  addFaceToLoadGroup: (groupId: number, face: Omit<BcFaceEntry, "id">) =>
    set((s) => {
      const group = s.loadGroups.find((g) => g.id === groupId);
      if (!group) return;
      group.faces.push(faceEntry(face, () => s.nextFaceEntryId++));
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  // Replace a load group's values in place, keeping its faces. Mirrors
  // createLoadGroup: force/moment carry their vector in `components` (the
  // source of truth, with dof/totalForce derived as the legacy summary);
  // pressure carries its magnitude in totalForce and has no vector.
  updateLoadGroup: (
    id: number,
    kind: LoadKind,
    totalForceArg: number,
    components?: [number, number, number],
  ) =>
    set((s) => {
      const group = s.loadGroups.find((g) => g.id === id);
      if (!group) return;
      const { dof, totalForce } = components
        ? summarizeComponents(components, kind)
        : { dof: 0, totalForce: totalForceArg };
      group.kind = kind;
      group.dof = dof;
      group.totalForce = totalForce;
      if (components) group.components = components;
      else delete group.components;
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  // A name is not physics, so the result stands. The loads are rebuilt only
  // because each surface load carries its group's name into solve refusals.
  renameLoadGroup: (id: number, name: string) => {
    const valid = validGroupName(name);
    set((s) => {
      const group = s.loadGroups.find((g) => g.id === id);
      if (!group) return;
      group.name = valid;
      rebuildShownLoads(s);
    });
  },

  removeFaceFromLoadGroup: (groupId: number, faceId: number) =>
    set((s) => {
      const group = s.loadGroups.find((g) => g.id === groupId);
      if (!group) return;
      group.faces = group.faces.filter((f) => f.id !== faceId);
      if (group.faces.length === 0)
        s.loadGroups = s.loadGroups.filter((g) => g.id !== groupId);
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  deleteLoadGroup: (id: number) =>
    set((s) => {
      s.loadGroups = s.loadGroups.filter((g) => g.id !== id);
      rebuildShownLoads(s);
      invalidateResults(s);
    }),

  clearLoads: () =>
    set((s) => {
      s.loadGroups = [];
      s.loads = [];
      s.surfaceLoads = [];
      invalidateResults(s);
    }),
});
