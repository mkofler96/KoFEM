// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Coupling slice: surface-to-point couplings (see lib/coupling.ts) and the
// lifecycle of the reference-point node each one owns.

import { nextReferenceNodeId } from "../lib/waitingGroups";
import type { MidSurfaceLinks } from "../lib/cadShell";
import type { SliceCreator } from "./modelStore";
import { invalidateResults } from "./invalidateResults";
import { tr } from "../i18n/useLocale";
import { namesMessages } from "../i18n/messages/names";
import type { Element, Node } from "./geometrySlice";
import type { CouplingDefinition, CouplingKind } from "../lib/coupling";
import { ALL_DOFS } from "../lib/coupling";
import { placeReferenceOnBeam, releaseBeamNode } from "../lib/beamReference";
import type { Property } from "../workers/solverTypes";
import type { WaitingGroups } from "../lib/waitingGroups";
import {
  faceEntry,
  validGroupName,
  type BcFaceEntry,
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

// A surface-to-point coupling — the picked surface, the reference point it is
// idealised to, and how the two are tied (see lib/coupling.ts).
//
// The reference point is a real node of the model: it is appended to `nodes`
// when the coupling is created and removed with it. That is what a reference
// point IS in a solver deck, and it means a BC or a load reaches it through
// exactly the machinery every other node uses — `refNodeId` in a face entry,
// nothing special anywhere downstream. The invariant it rests on: a node that
// belongs to no element exists only because a coupling created it, so deleting
// the coupling must delete the node (deleteCouplingGroup does).
export interface CouplingGroup extends CouplingDefinition {
  id: number;
  name: string; // e.g. "Coupling1"
  faces: BcFaceEntry[];
  // The reference point's position, mirrored from the node so the panel can
  // edit it without reaching into the mesh.
  point: [number, number, number];
}

export interface CouplingSlice {
  couplingGroups: CouplingGroup[];
  nextCouplingGroupId: number;

  // Creating a coupling also creates its reference point node; deleting one
  // removes that node again.
  createCouplingGroup(
    faces: Omit<BcFaceEntry, "id">[],
    point: [number, number, number],
    kind: CouplingKind,
    dofs: number[],
  ): void;
  // For geometry without a mesh: the coupling waits (lib/waitingGroups), and
  // the first mesh puts it on its nodes of the CAD faces. Returns the node of
  // its reference point, which a support or load can be put on already.
  prepareCouplingGroup(
    name: string,
    faces: (Omit<BcFaceEntry, "id"> & { cadFaceId: number })[],
    point: [number, number, number],
    kind: CouplingKind,
    dofs: number[],
  ): number;
  addFaceToCouplingGroup(groupId: number, face: Omit<BcFaceEntry, "id">): void;
  updateCouplingGroup(
    id: number,
    kind: CouplingKind,
    dofs: number[],
    point: [number, number, number],
  ): void;
  removeFaceFromCouplingGroup(groupId: number, faceId: number): void;
  deleteCouplingGroup(id: number): void;
  renameCouplingGroup(id: number, name: string): void;
  clearCouplings(): void;
}

// The reference point is a NODE, created and destroyed with its coupling — see
// CouplingGroup.
export const createCouplingSlice: SliceCreator<CouplingSlice> = (set, get) => ({
  couplingGroups: [],
  nextCouplingGroupId: 1,

  createCouplingGroup: (
    faces: Omit<BcFaceEntry, "id">[],
    point: [number, number, number],
    kind: CouplingKind,
    dofs: number[],
  ) =>
    set((s) => {
      const refNodeId = nextReferenceNodeId(
        s.nodes.map((node) => node.id),
        s.waitingGroups.couplings.map((w) => w.group),
      );
      s.nodes.push({ id: refNodeId, x: point[0], y: point[1], z: point[2] });
      const group: CouplingGroup = {
        id: s.nextCouplingGroupId,
        name: tr(namesMessages).coupling(s.nextCouplingGroupId),
        kind,
        dofs: kind === "kinematic" ? dofs : ALL_DOFS,
        refNodeId,
        point,
        faces: faces.map((face) => faceEntry(face, () => s.nextFaceEntryId++)),
      };
      s.couplingGroups.push(group);
      placeOnBeam(s, group);
      s.nextCouplingGroupId++;
      invalidateResults(s);
    }),

  prepareCouplingGroup: (name, faces, point, kind, dofs) => {
    const valid = validGroupName(name);
    const refNodeId = nextReferenceNodeId(
      [],
      get().waitingGroups.couplings.map((w) => w.group),
    );
    set((s) => {
      if (s.nodes.length > 0)
        throw new Error(
          `Cannot prepare coupling "${valid}": there is a mesh to put it on`,
        );
      const waiting = s.waitingGroups.couplings;
      const group: CouplingGroup = {
        id: s.nextCouplingGroupId++,
        name: valid,
        kind,
        dofs: kind === "kinematic" ? dofs : ALL_DOFS,
        refNodeId,
        point,
        faces: faces.map((face) => faceEntry(face, () => s.nextFaceEntryId++)),
      };
      s.waitingGroups = {
        ...s.waitingGroups,
        couplings: [...waiting, { at: waiting.length, group }],
      };
    });
    return refNodeId;
  },

  addFaceToCouplingGroup: (groupId: number, face: Omit<BcFaceEntry, "id">) =>
    set((s) => {
      const group = s.couplingGroups.find((c) => c.id === groupId);
      if (!group) return;
      group.faces.push(faceEntry(face, () => s.nextFaceEntryId++));
      invalidateResults(s);
    }),

  updateCouplingGroup: (
    id: number,
    kind: CouplingKind,
    dofs: number[],
    point: [number, number, number],
  ) =>
    set((s) => {
      const group = s.couplingGroups.find((c) => c.id === id);
      if (!group) return;
      group.kind = kind;
      // A distributing coupling ties all six DOFs of its reference point by
      // construction — the mask is a kinematic-only control, so storing a
      // partial one would describe a constraint the solver does not apply.
      group.dofs = kind === "kinematic" ? dofs : ALL_DOFS;
      group.point = point;
      leaveBeam(s, group.refNodeId);
      const refNode = s.nodes.find((node) => node.id === group.refNodeId);
      if (refNode) {
        refNode.x = point[0];
        refNode.y = point[1];
        refNode.z = point[2];
      }
      placeOnBeam(s, group);
      // Moving the point changes the lever arms of a moment applied to it.
      s.loads = rebuildLoads(s.loadGroups, s.couplingGroups);
      invalidateResults(s);
    }),

  // A coupling with no surface grips nothing, so losing its last face removes
  // it — the same rule a BC group follows.
  removeFaceFromCouplingGroup: (groupId: number, faceId: number) =>
    set((s) => {
      const group = s.couplingGroups.find((c) => c.id === groupId);
      if (!group) return;
      group.faces = group.faces.filter((face) => face.id !== faceId);
      if (group.faces.length === 0) removeCoupling(s, groupId);
      invalidateResults(s);
    }),

  // A name is not physics: the connection and the result stand.
  renameCouplingGroup: (id: number, name: string) => {
    const valid = validGroupName(name);
    set((s) => {
      const group = s.couplingGroups.find((g) => g.id === id);
      if (!group) return;
      group.name = valid;
    });
  },

  deleteCouplingGroup: (id: number) =>
    set((s) => {
      removeCoupling(s, id);
      invalidateResults(s);
    }),

  clearCouplings: () =>
    set((s) => {
      for (const group of [...s.couplingGroups]) removeCoupling(s, group.id);
      invalidateResults(s);
    }),
});

// The supports and loads that act on coupling `id`'s reference point, which
// deleting the coupling deletes with it (removeCoupling), by name.
export function couplingDependents(
  s: {
    couplingGroups: CouplingGroup[];
    bcGroups: NamedBcGroup[];
    loadGroups: NamedLoadGroup[];
  },
  id: number,
): string[] {
  const group = s.couplingGroups.find((c) => c.id === id);
  if (!group) return [];
  const onPoint = (g: { faces: BcFaceEntry[] }) =>
    g.faces.some((face) => face.nodeIds.includes(group.refNodeId));
  return [...s.bcGroups, ...s.loadGroups].filter(onPoint).map((g) => g.name);
}

// Drop a coupling and the reference point node it owns, together with the BCs
// and loads that were applied to that point. Leaving them behind would leave
// constraints on a node that no longer exists — and, because a reference point
// belongs to no element, a free node in the mesh that the all-solid solve would
// assemble into a singular system.
function removeCoupling(
  s: BeamState & {
    couplingGroups: CouplingGroup[];
    bcGroups: NamedBcGroup[];
    loadGroups: NamedLoadGroup[];
    nodes: Node[];
    elements: Element[];
    midSurfaceLinks: MidSurfaceLinks | null;
    constraints: Constraint[];
    loads: Load[];
    surfaceLoads: SurfaceLoad[];
  },
  id: number,
): void {
  const group = s.couplingGroups.find((c) => c.id === id);
  if (!group) return;
  s.couplingGroups = s.couplingGroups.filter((c) => c.id !== id);
  leaveBeam(s, group.refNodeId);
  s.nodes = s.nodes.filter((node) => node.id !== group.refNodeId);

  // A group left with nothing by the point goes with it. One that had no
  // selection applied before (all of it waits for a suppressed body,
  // lib/waitingGroups) is no business of this coupling and stays.
  const withoutPoint = <T extends { faces: BcFaceEntry[] }>(groups: T[]): T[] =>
    groups.flatMap((g) => {
      const faces = g.faces.filter(
        (face) => !face.nodeIds.includes(group.refNodeId),
      );
      return faces.length === 0 && g.faces.length > 0 ? [] : [{ ...g, faces }];
    });
  s.bcGroups = withoutPoint(s.bcGroups);
  s.loadGroups = withoutPoint(s.loadGroups);
  s.constraints = rebuildConstraints(s.bcGroups);
  s.loads = rebuildLoads(s.loadGroups, s.couplingGroups);
  s.surfaceLoads = rebuildSurfaceLoads(
    s.loadGroups,
    s.elements,
    s.couplingGroups,
    s.midSurfaceLinks,
  );
}

interface BeamState {
  nodes: Node[];
  elements: Element[];
  properties: Property[];
  couplingGroups: CouplingGroup[];
  waitingGroups: WaitingGroups;
}

function firstFreeNodeId(s: BeamState): number {
  return nextReferenceNodeId(
    s.nodes.map((node) => node.id),
    s.waitingGroups.couplings.map((w) => w.group),
  );
}

// A reference point on a beam's axis is a node of that beam (KOF-658,
// lib/beamReference): the beam's elements are split to pass through it.
function placeOnBeam(s: BeamState, group: CouplingGroup): void {
  const placed = placeReferenceOnBeam(
    { nodes: s.nodes, elements: s.elements },
    group,
    s.couplingGroups,
    s.properties,
    firstFreeNodeId(s),
  );
  s.nodes = placed.nodes;
  s.elements = placed.elements;
}

// A reference point that moves or goes hands its place in a beam to a plain
// node.
function leaveBeam(s: BeamState, refNodeId: number): void {
  const released = releaseBeamNode(
    { nodes: s.nodes, elements: s.elements },
    refNodeId,
    firstFreeNodeId(s),
  );
  s.nodes = released.nodes;
  s.elements = released.elements;
}
