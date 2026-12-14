// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The supports, loads and connections a split keeps (KOF-628). The engine
// traces every face of the split geometry back to the face it was, when the
// cut left it unchanged (split_geometry's faceSources, from the OCCT
// splitter's history). A selection picked as such a whole CAD face is kept on
// the face's new number; the split drops the mesh, so its nodes are left for
// the next mesh to resolve, as a re-mesh does (lib/remeshGroups). What is on
// a face the cut changed is cleared and named, as are picks that are not a
// whole CAD face and picks on one side of an interface, which the edit
// bonds again.

import type { BcFaceEntry } from "../store/boundaryGroups";
import type { CouplingGroup } from "../store/couplingSlice";
import { tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";
import type { CarriedGroups } from "./remeshGroups";
import { NOTHING_WAITS, type ModelGroups } from "./waitingGroups";

export function groupsAfterEdit(
  groups: ModelGroups,
  // Entry j: the old CAD face that new face j+1 is, or 0 for a new or changed
  // face.
  faceSources: readonly number[],
): CarriedGroups {
  const newFace = new Map<number, number>();
  faceSources.forEach((old, j) => {
    if (old === 0) return;
    if (newFace.has(old))
      throw new Error(
        `Geometry edit: old face ${old} is the source of two faces of the edited geometry`,
      );
    newFace.set(old, j + 1);
  });
  const text = tr(meshMessages);
  const dropped: string[] = [];
  let kept = 0;

  const keepFace = (entry: BcFaceEntry): BcFaceEntry | null => {
    if (entry.cadFaceId === undefined || entry.solidId !== undefined)
      return null;
    const cadFaceId = newFace.get(entry.cadFaceId);
    return cadFaceId === undefined
      ? null
      : { ...entry, cadFaceId, nodeIds: [] };
  };
  const why = (entry: BcFaceEntry): string =>
    entry.cadFaceId === undefined
      ? entry.geometry === "edge"
        ? text.edgePick
        : entry.geometry === "point"
          ? text.nodePick
          : text.notWholeFace
      : entry.solidId !== undefined
        ? text.interfaceSideAfterEdit(entry.cadFaceId)
        : text.changedByEdit(entry.cadFaceId);

  // A coupling is kept when the faces it grips all are: its surface is what
  // it spreads its point's load over.
  const couplingGroups: CouplingGroup[] = [];
  const keptPoints = new Set<number>();
  const droppedPoints = new Map<number, string>();
  for (const coupling of groups.couplingGroups) {
    const faces = coupling.faces.map(keepFace);
    if (faces.every((entry) => entry !== null) && faces.length > 0) {
      couplingGroups.push({ ...coupling, faces });
      keptPoints.add(coupling.refNodeId);
      kept += faces.length;
      continue;
    }
    coupling.faces.forEach((entry, k) => {
      if (faces[k] === null)
        dropped.push(text.droppedEntry(coupling.name, entry.label, why(entry)));
    });
    dropped.push(text.nothingToGrip(coupling.name));
    droppedPoints.set(coupling.refNodeId, coupling.name);
  }

  const carry = (owner: string, entries: BcFaceEntry[]): BcFaceEntry[] => {
    const out: BcFaceEntry[] = [];
    for (const entry of entries) {
      const point = entry.nodeIds.length === 1 ? entry.nodeIds[0] : null;
      if (point !== null && keptPoints.has(point)) {
        out.push(entry);
        kept++;
        continue;
      }
      const coupling = point === null ? undefined : droppedPoints.get(point);
      if (coupling !== undefined) {
        dropped.push(text.droppedReferencePoint(owner, entry.label, coupling));
        continue;
      }
      const moved = keepFace(entry);
      if (moved === null) {
        dropped.push(text.droppedEntry(owner, entry.label, why(entry)));
        continue;
      }
      out.push(moved);
      kept++;
    }
    return out;
  };
  const keepGroup = <G extends { name: string; faces: BcFaceEntry[] }>(
    group: G,
  ): G[] => {
    const faces = carry(group.name, group.faces);
    if (faces.length > 0) return [{ ...group, faces }];
    dropped.push(text.nothingToApplyTo(group.name));
    return [];
  };
  const keepPair = <
    G extends { name: string; facesA: BcFaceEntry[]; facesB: BcFaceEntry[] },
  >(
    pair: G,
    gone: (name: string) => string,
  ): G[] => {
    const facesA = carry(text.tieSideA(pair.name), pair.facesA);
    const facesB = carry(text.tieSideB(pair.name), pair.facesB);
    if (facesA.length > 0 && facesB.length > 0)
      return [{ ...pair, facesA, facesB }];
    dropped.push(gone(pair.name));
    return [];
  };

  return {
    bcGroups: groups.bcGroups.flatMap(keepGroup),
    loadGroups: groups.loadGroups.flatMap(keepGroup),
    tieGroups: groups.tieGroups.flatMap((tie) =>
      keepPair(tie, text.nothingToTie),
    ),
    contactGroups: groups.contactGroups.flatMap((contact) =>
      keepPair(contact, text.nothingToTouch),
    ),
    couplingGroups,
    referenceNodes: [],
    kept,
    dropped,
    waiting: NOTHING_WAITS,
    waitingNames: [],
  };
}
