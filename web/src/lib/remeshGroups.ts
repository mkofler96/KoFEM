// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Carrying supports, loads and ties over to a new mesh of the same geometry.
//
// A group entry is a node set, and node ids mean nothing on another mesh — so
// a re-mesh used to clear every group, and a finer mesh of a finished model
// came back with no supports and no loads. An entry picked as a whole CAD face
// remembers that face (BcFaceEntry.cadFaceId), and the new mesh says which of
// its surface triangles lie on which CAD face (surfaceFaceIds), so the entry is
// re-resolved to the new mesh's nodes of the same face. An Edge entry picked on
// the rim a shell collapsed a CAD face to (lib/shellRim) remembers that face
// too, and is re-resolved to the face's rim on the new mesh. A coupling's
// surface follows its CAD faces the same way; its reference point, a node that
// belongs to no element, is re-created on the new mesh at the coupling's point,
// and a support or load picked on the old point is re-pointed to the new one
// (KOF-422). Everything else is dropped and named, so the user knows exactly
// what to pick again:
//   - an edge or node pick, or a flood-fill face (no CAD face behind it)
//   - a face the new mesh does not have on its surface — e.g. a wall the mesh
//     idealised as a shell mid-surface since the pick
//   - a support or load on the reference point of a coupling that was dropped
// The geometry must be the one the entries were picked on: a geometry edit
// (split, import) renumbers the CAD faces and clears the groups itself.

import type {
  BcFaceEntry,
  NamedBcGroup,
  NamedLoadGroup,
} from "../store/boundaryGroups";
import type { CouplingGroup } from "../store/couplingSlice";
import type { Element, Node } from "../store/geometrySlice";
import type { TieGroup } from "../store/tieSlice";
import type { ContactGroup } from "../store/contactSlice";
import { tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";
import { surfaceTriangleOwners } from "./interfaceSplit";
import {
  nextReferenceNodeId,
  type ModelGroups,
  type WaitingEntry,
  type WaitingGroups,
} from "./waitingGroups";

export interface CarriedGroups {
  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  tieGroups: TieGroup[];
  contactGroups: ContactGroup[];
  couplingGroups: CouplingGroup[];
  // The reference point node of each carried coupling, numbered after the new
  // mesh's nodes: the caller appends them to the mesh.
  referenceNodes: Node[];
  // Entries re-resolved on the new mesh.
  kept: number;
  // One line per entry, group or coupling that could not be carried.
  dropped: string[];
  // What waits for a suppressed body, and the names of its groups.
  waiting: WaitingGroups;
  waitingNames: string[];
}

// Node ids of every CAD face on the new mesh's surface.
function nodesByCadFace(
  surfaceTriangles: [number, number, number][],
  surfaceFaceIds: number[],
  nodeIds: Set<number>,
): Map<number, number[]> {
  const sets = new Map<number, Set<number>>();
  for (let t = 0; t < surfaceTriangles.length; t++) {
    const face = surfaceFaceIds[t];
    let set = sets.get(face);
    if (!set) {
      set = new Set();
      sets.set(face, set);
    }
    for (const node of surfaceTriangles[t])
      if (nodeIds.has(node)) set.add(node);
  }
  const out = new Map<number, number[]>();
  for (const [face, set] of sets)
    if (set.size > 0)
      out.set(
        face,
        [...set].sort((a, b) => a - b),
      );
  return out;
}

// Node ids of each side of every CAD face on the new mesh's surface, keyed
// `face:solid`: the nodes of the face's triangles a tetrahedron of that body
// owns (`owners`, two bodies per triangle, 0 for none: surfaceTriangleOwners).
// A face between two bonded bodies has one set of nodes on both sides; on a
// removed interface each side has its own (KOF-541).
export function nodesByCadFaceSide(
  surfaceTriangles: [number, number, number][],
  surfaceFaceIds: number[],
  owners: Uint32Array,
): Map<string, number[]> {
  const sets = new Map<string, Set<number>>();
  surfaceTriangles.forEach((corners, at) => {
    for (const body of [owners[2 * at], owners[2 * at + 1]]) {
      if (body === 0) continue;
      const side = `${surfaceFaceIds[at]}:${body}`;
      let set = sets.get(side);
      if (!set) {
        set = new Set();
        sets.set(side, set);
      }
      for (const node of corners) set.add(node);
    }
  });
  return new Map(
    [...sets].map(([side, set]) => [side, [...set].sort((p, q) => p - q)]),
  );
}

// Whether any entry was picked on one side of an interface face: only then
// does a re-mesh need the faces' sides (nodesByCadFaceSide), a pass over every
// tetrahedron.
function hasSideEntries(groups: {
  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  tieGroups: TieGroup[];
  couplingGroups: CouplingGroup[];
  contactGroups: ContactGroup[];
}): boolean {
  const entries = [
    ...groups.bcGroups.flatMap((g) => g.faces),
    ...groups.loadGroups.flatMap((g) => g.faces),
    ...groups.couplingGroups.flatMap((g) => g.faces),
    ...groups.tieGroups.flatMap((g) => [...g.facesA, ...g.facesB]),
    ...groups.contactGroups.flatMap((g) => [...g.facesA, ...g.facesB]),
  ];
  return entries.some((entry) => entry.solidId !== undefined);
}

function sidesOf(
  surfaceTriangles: [number, number, number][] | null,
  surfaceFaceIds: number[] | null,
  nodeIds: Set<number>,
  elements: readonly Pick<Element, "id" | "type" | "nodeIds" | "propertyId">[],
): Map<string, number[]> {
  if (!surfaceTriangles || !surfaceFaceIds)
    throw new Error(
      "Cannot carry a pick on one side of an interface face: the new mesh has no surface triangles with CAD faces",
    );
  if (elements.length === 0)
    throw new Error(
      "Cannot carry a pick on one side of an interface face: no elements were given to tell the sides apart",
    );
  return nodesByCadFaceSide(
    surfaceTriangles,
    surfaceFaceIds,
    surfaceTriangleOwners(nodeIds, elements, surfaceTriangles),
  );
}

function whyNotCarried(entry: BcFaceEntry): string {
  const text = tr(meshMessages);
  if (entry.cadFaceId !== undefined && entry.geometry === "edge")
    return text.notOnShellRim(entry.cadFaceId);
  if (entry.cadFaceId !== undefined) return text.notOnSurface(entry.cadFaceId);
  if (entry.geometry === "edge") return text.edgePick;
  if (entry.geometry === "point") return text.nodePick;
  return text.notWholeFace;
}

// The bodies a mesh left out as suppressed, and the bodies each CAD face
// belongs to (two for a face between bodies): what is picked on a face of
// suppressed bodies only waits for them (lib/waitingGroups).
export interface SuppressedFaces {
  bodies: ReadonlySet<number>;
  faceBodies: ReadonlyMap<number, readonly number[]>;
}

const NONE_SUPPRESSED: SuppressedFaces = {
  bodies: new Set(),
  faceBodies: new Map(),
};

export function carryGroupsToMesh(
  groups: ModelGroups,
  surfaceTriangles: [number, number, number][] | null,
  surfaceFaceIds: number[] | null,
  nodeIds: Set<number>,
  // The rim nodes of each CAD face a shell collapsed (lib/shellRim) on the new
  // mesh.
  rimNodesByFace: Map<number, number[]> = new Map(),
  // The facet nodes of each top and bottom face of a CAD mid-surface on the
  // new mesh (lib/cadShell shellFaceNodes). A bottom face has no surface
  // triangles of its own: its facets are the top face's.
  shellFaceNodesByFace: Map<number, number[]> = new Map(),
  // The new mesh's elements: an entry picked on one side of an interface face
  // re-resolves to that body's side of the face (nodesByCadFaceSide). Needed
  // only when such an entry exists.
  elements: readonly Pick<
    Element,
    "id" | "type" | "nodeIds" | "propertyId"
  >[] = [],
  suppressed: SuppressedFaces = NONE_SUPPRESSED,
): CarriedGroups {
  const faceNodes =
    surfaceTriangles && surfaceFaceIds
      ? nodesByCadFace(surfaceTriangles, surfaceFaceIds, nodeIds)
      : new Map<number, number[]>();
  for (const [face, nodes] of shellFaceNodesByFace) faceNodes.set(face, nodes);
  const sideNodesByFace = hasSideEntries(groups)
    ? sidesOf(surfaceTriangles, surfaceFaceIds, nodeIds, elements)
    : new Map<string, number[]>();
  const text = tr(meshMessages);
  const dropped: string[] = [];
  let kept = 0;

  const nodesOf = (entry: BcFaceEntry): number[] | undefined =>
    entry.cadFaceId === undefined
      ? undefined
      : entry.geometry === "edge"
        ? rimNodesByFace.get(entry.cadFaceId)
        : entry.solidId !== undefined
          ? sideNodesByFace.get(`${entry.cadFaceId}:${entry.solidId}`)
          : faceNodes.get(entry.cadFaceId);
  // A whole CAD face the mesh does not have because its bodies are suppressed.
  const onSuppressedBody = (entry: BcFaceEntry): boolean => {
    if (entry.cadFaceId === undefined || nodesOf(entry) !== undefined)
      return false;
    const bodies =
      entry.solidId !== undefined
        ? [entry.solidId]
        : suppressed.faceBodies.get(entry.cadFaceId);
    return (
      bodies !== undefined &&
      bodies.length > 0 &&
      bodies.every((body) => suppressed.bodies.has(body))
    );
  };

  // Connections on a suppressed body wait whole, and so does whatever is
  // picked on a waiting coupling's reference point.
  const waitingCouplings = groups.couplingGroups.filter((c) =>
    c.faces.some(onSuppressedBody),
  );
  const waitingPoints = new Set(waitingCouplings.map((c) => c.refNodeId));
  const waits = (entry: BcFaceEntry): boolean =>
    onSuppressedBody(entry) ||
    (entry.nodeIds.length === 1 && waitingPoints.has(entry.nodeIds[0]));
  const waitsWhole = (c: { facesA: BcFaceEntry[]; facesB: BcFaceEntry[] }) =>
    [...c.facesA, ...c.facesB].some(onSuppressedBody);
  const waiting: WaitingGroups = {
    bcEntries: [],
    loadEntries: [],
    ties: groups.tieGroups.flatMap((group, at) =>
      waitsWhole(group) ? [{ at, group }] : [],
    ),
    contacts: groups.contactGroups.flatMap((group, at) =>
      waitsWhole(group) ? [{ at, group }] : [],
    ),
    couplings: groups.couplingGroups.flatMap((group, at) =>
      waitingCouplings.includes(group) ? [{ at, group }] : [],
    ),
  };

  // Old reference point node → the coupling it belonged to, and its new node
  // when the coupling came across.
  const referencePoints = new Map<
    number,
    { coupling: string; newId: number | null }
  >();
  const pointOf = (entry: BcFaceEntry) =>
    entry.nodeIds.length === 1
      ? referencePoints.get(entry.nodeIds[0])
      : undefined;

  const carry = (owner: string, entries: BcFaceEntry[]): BcFaceEntry[] => {
    const out: BcFaceEntry[] = [];
    for (const entry of entries) {
      const point = pointOf(entry);
      if (point !== undefined) {
        if (point.newId === null) {
          dropped.push(
            text.droppedReferencePoint(owner, entry.label, point.coupling),
          );
          continue;
        }
        out.push({ ...entry, nodeIds: [point.newId] });
        kept++;
        continue;
      }
      const nodes = nodesOf(entry);
      if (!nodes) {
        dropped.push(
          text.droppedEntry(owner, entry.label, whyNotCarried(entry)),
        );
        continue;
      }
      out.push({ ...entry, nodeIds: nodes });
      kept++;
    }
    return out;
  };

  // A support's or load's selections: those that wait are set aside with
  // their place in the group, the rest are carried. A group whose selections
  // all wait stays, applying to nothing until its body is back.
  const carryGroup = <
    G extends { id: number; name: string; faces: BcFaceEntry[] },
  >(
    group: G,
    aside: WaitingEntry[],
  ): G | null => {
    const live: BcFaceEntry[] = [];
    group.faces.forEach((entry, at) => {
      if (waits(entry)) aside.push({ groupId: group.id, at, entry });
      else live.push(entry);
    });
    const faces = carry(group.name, live);
    if (faces.length > 0 || live.length < group.faces.length)
      return { ...group, faces };
    dropped.push(text.nothingToApplyTo(group.name));
    return null;
  };

  // Couplings first: a support or load on a reference point follows the point.
  let nextNodeId = nextReferenceNodeId(nodeIds, waitingCouplings);
  const couplingGroups: CouplingGroup[] = [];
  const referenceNodes: Node[] = [];
  for (const coupling of groups.couplingGroups) {
    if (waitingCouplings.includes(coupling)) continue;
    const faces = carry(coupling.name, coupling.faces);
    if (faces.length === 0) {
      dropped.push(text.nothingToGrip(coupling.name));
      referencePoints.set(coupling.refNodeId, {
        coupling: coupling.name,
        newId: null,
      });
      continue;
    }
    const refNodeId = nextNodeId++;
    const [x, y, z] = coupling.point;
    referenceNodes.push({ id: refNodeId, x, y, z });
    referencePoints.set(coupling.refNodeId, {
      coupling: coupling.name,
      newId: refNodeId,
    });
    couplingGroups.push({ ...coupling, faces, refNodeId });
  }

  const bcGroups = groups.bcGroups.flatMap(
    (group) => carryGroup(group, waiting.bcEntries) ?? [],
  );
  const loadGroups = groups.loadGroups.flatMap(
    (group) => carryGroup(group, waiting.loadEntries) ?? [],
  );
  // A tie joins two surfaces; with either side gone there is nothing to join.
  const tieGroups: TieGroup[] = [];
  for (const tie of groups.tieGroups) {
    if (waiting.ties.some((w) => w.group === tie)) continue;
    const facesA = carry(text.tieSideA(tie.name), tie.facesA);
    const facesB = carry(text.tieSideB(tie.name), tie.facesB);
    if (facesA.length > 0 && facesB.length > 0)
      tieGroups.push({ ...tie, facesA, facesB });
    else dropped.push(text.nothingToTie(tie.name));
  }
  // So does a contact.
  const contactGroups: ContactGroup[] = [];
  for (const contact of groups.contactGroups) {
    if (waiting.contacts.some((w) => w.group === contact)) continue;
    const facesA = carry(text.tieSideA(contact.name), contact.facesA);
    const facesB = carry(text.tieSideB(contact.name), contact.facesB);
    if (facesA.length > 0 && facesB.length > 0)
      contactGroups.push({ ...contact, facesA, facesB });
    else dropped.push(text.nothingToTouch(contact.name));
  }

  return {
    bcGroups,
    loadGroups,
    tieGroups,
    contactGroups,
    couplingGroups,
    referenceNodes,
    kept,
    dropped,
    waiting,
    waitingNames: waitingNames(groups, waiting),
  };
}

// The names of what waits, in the order the model lists it.
function waitingNames(groups: ModelGroups, waiting: WaitingGroups): string[] {
  const ids = (entries: WaitingEntry[]) =>
    new Set(entries.map((w) => w.groupId));
  const bc = ids(waiting.bcEntries);
  const load = ids(waiting.loadEntries);
  return [
    ...groups.bcGroups.filter((g) => bc.has(g.id)).map((g) => g.name),
    ...groups.loadGroups.filter((g) => load.has(g.id)).map((g) => g.name),
    ...waiting.ties.map((w) => w.group.name),
    ...waiting.contacts.map((w) => w.group.name),
    ...waiting.couplings.map((w) => w.group.name),
  ];
}

// One sentence for the mesh panel: what the user has to pick again with what
// came across beside it, and what waits for a suppressed body. Null when
// there is neither.
export function remeshNotice(carried: CarriedGroups): string | null {
  const carriedNotice = carriedText(carried);
  if (carried.waitingNames.length === 0) return carriedNotice;
  const waits = tr(meshMessages).waitingForSuppressed(
    carried.waitingNames.join(", "),
  );
  return carriedNotice === null ? waits : `${carriedNotice} ${waits}`;
}

// Null when nothing was cleared: a group that kept its faces leaves the user
// nothing to decide (KOF-633).
function carriedText(carried: CarriedGroups): string | null {
  if (carried.dropped.length === 0) return null;
  // A support or load whose selections all wait for a suppressed body is
  // named as waiting, not as kept.
  const applied = (groups: { faces: unknown[] }[]) =>
    groups.filter((group) => group.faces.length > 0).length;
  const groups =
    applied(carried.bcGroups) +
    applied(carried.loadGroups) +
    carried.tieGroups.length +
    carried.contactGroups.length;
  const couplings = carried.couplingGroups.length;
  const text = tr(meshMessages);
  const keptGroups = groups > 0 ? text.keptGroups(groups) : null;
  const keptCouplings = couplings > 0 ? text.keptCouplings(couplings) : null;
  const kept =
    keptGroups !== null && keptCouplings !== null
      ? text.keptAndKept(keptGroups, keptCouplings)
      : (keptGroups ?? keptCouplings);
  const keptText = kept !== null ? text.keptOnFaces(kept) : text.noGroupKept;
  return text.pickAgain(keptText, carried.dropped.join("; "));
}
