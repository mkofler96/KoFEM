// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What waits for a suppressed body (KOF-628). A suppressed body is left out of
// the mesh, so the CAD faces picked on it are not on the new mesh's surface.
// Its supports, loads and connections are not cleared: a re-mesh
// (lib/remeshGroups) sets them aside here, and the next re-mesh puts them back
// where they were before it carries the model over, so un-suppressing the
// body gives back the model it was.
//
// A support or load waits selection by selection: the rest of the group still
// applies to the bodies that are meshed. A tie, contact or coupling joins its
// surfaces, and one surface without the others means nothing, so it waits
// whole, and a support or load on a waiting coupling's reference point waits
// with it.
//
// A coupling made before there is a mesh (a host's bolts and joints,
// lib/hostBolts and lib/hostLoads) waits the same way, for the first mesh.

import type {
  BcFaceEntry,
  NamedBcGroup,
  NamedLoadGroup,
} from "../store/boundaryGroups";
import type { TieGroup } from "../store/tieSlice";
import type { ContactGroup } from "../store/contactSlice";
import type { CouplingGroup } from "../store/couplingSlice";

// A selection of the group `groupId`, at position `at` in its faces.
export interface WaitingEntry {
  groupId: number;
  at: number;
  entry: BcFaceEntry;
}

// A connection, at position `at` in its list.
export interface WaitingConnection<T> {
  at: number;
  group: T;
}

export interface WaitingGroups {
  bcEntries: WaitingEntry[];
  loadEntries: WaitingEntry[];
  ties: WaitingConnection<TieGroup>[];
  contacts: WaitingConnection<ContactGroup>[];
  couplings: WaitingConnection<CouplingGroup>[];
}

export const NOTHING_WAITS: WaitingGroups = {
  bcEntries: [],
  loadEntries: [],
  ties: [],
  contacts: [],
  couplings: [],
};

export function nothingWaits(waiting: WaitingGroups): boolean {
  return (
    waiting.bcEntries.length === 0 &&
    waiting.loadEntries.length === 0 &&
    waiting.ties.length === 0 &&
    waiting.contacts.length === 0 &&
    waiting.couplings.length === 0
  );
}

export interface ModelGroups {
  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  tieGroups: TieGroup[];
  contactGroups: ContactGroup[];
  couplingGroups: CouplingGroup[];
}

// Insert `items` into `list` at their positions, lowest first, so each lands
// where it was when it was set aside. A position past the end (the list lost
// items meanwhile) appends.
function insertAt<T>(list: T[], items: { at: number; item: T }[]): T[] {
  const out = [...list];
  for (const { at, item } of [...items].sort((a, b) => a.at - b.at))
    out.splice(Math.min(at, out.length), 0, item);
  return out;
}

function withEntries<G extends { id: number; faces: BcFaceEntry[] }>(
  groups: G[],
  entries: WaitingEntry[],
): G[] {
  return groups.map((group) => {
    const mine = entries.filter((w) => w.groupId === group.id);
    if (mine.length === 0) return group;
    return {
      ...group,
      faces: insertAt(
        group.faces,
        mine.map((w) => ({ at: w.at, item: w.entry })),
      ),
    };
  });
}

const connections = <T>(list: T[], waiting: WaitingConnection<T>[]): T[] =>
  insertAt(
    list,
    waiting.map((w) => ({ at: w.at, item: w.group })),
  );

// The model's groups with everything that waited put back where it was. A
// selection whose group was deleted meanwhile is gone with its group.
export function restoreWaiting(
  groups: ModelGroups,
  waiting: WaitingGroups,
): ModelGroups {
  return {
    bcGroups: withEntries(groups.bcGroups, waiting.bcEntries),
    loadGroups: withEntries(groups.loadGroups, waiting.loadEntries),
    tieGroups: connections(groups.tieGroups, waiting.ties),
    contactGroups: connections(groups.contactGroups, waiting.contacts),
    couplingGroups: connections(groups.couplingGroups, waiting.couplings),
  };
}

// The first node id free for a new reference point: past every node of the
// mesh and past the points of the couplings that wait, which keep their ids
// while they are no nodes of the mesh. Giving one of those ids to another
// point would make the loads on the two points one point's when the body
// comes back.
export function nextReferenceNodeId(
  nodeIds: Iterable<number>,
  waitingCouplings: readonly { refNodeId: number }[],
): number {
  let highest = -1;
  for (const id of nodeIds) highest = Math.max(highest, id);
  for (const c of waitingCouplings) highest = Math.max(highest, c.refNodeId);
  return highest + 1;
}

// The selections of a new group `groupId`: those on the reference point of a
// coupling that waits, and those that apply now.
export function splitWaiting(
  groupId: number,
  entries: BcFaceEntry[],
  { couplings }: Pick<WaitingGroups, "couplings">,
): { live: BcFaceEntry[]; waiting: WaitingEntry[] } {
  const points = new Set(couplings.map(({ group }) => group.refNodeId));
  const live: BcFaceEntry[] = [];
  const waiting: WaitingEntry[] = [];
  entries.forEach((entry, at) => {
    if (entry.nodeIds.length === 1 && points.has(entry.nodeIds[0]))
      waiting.push({ groupId, at, entry });
    else live.push(entry);
  });
  return { live, waiting };
}

// The group ids whose selections wait, for the model tree to mark them.
export function waitingGroupIds(waiting: WaitingGroups): {
  bc: Set<number>;
  load: Set<number>;
} {
  return {
    bc: new Set(waiting.bcEntries.map((w) => w.groupId)),
    load: new Set(waiting.loadEntries.map((w) => w.groupId)),
  };
}
