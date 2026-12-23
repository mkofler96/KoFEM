// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Body-to-body interfaces of a multibody assembly (KOF-170, issue #354).
//
// On import the engine imprints touching solids (BOPAlgo_MakeConnected, issue
// #353): where two bodies touch, the face exists once and both solids own it,
// so the mesh is conforming across it and the bodies are bonded. The engine
// reports which solid owns each tessellation triangle (`bodyIds`) and which CAD
// face it lies on (`faceIds`), emitting a shared face once per owning solid.
// A CAD face that appears under two bodies is therefore an interface between
// them — detection reads only that face → body ownership, never the triangle
// geometry.
//
// An interface groups every face shared by one pair of bodies. Its `type` is a
// per-interface choice; "bonded" is the only one for now — the conforming mesh
// already models it, so the solver needs nothing extra. Further types
// (frictional, adhesive) extend INTERFACE_TYPES without a redesign.
//
// The user can remove an interface (KOF-541): the bodies then stop being
// joined across its faces, for good (undo comes with KOF-558). It leaves the
// tree but stays in the list, marked removed, so the next mesh gives each body
// its own nodes on those faces (lib/interfaceSplit) and the bodies interact
// only through a tie or contact the user adds.

import type { Property, StepTessellation } from "../store/geometrySlice";
import { isCadBody } from "../store/geometrySlice";
import { bodyOf, sameBody, solidName } from "./regions";
import { tr } from "../i18n/useLocale";
import { geometryMessages } from "../i18n/messages/geometry";
import { fileRefusalMessages } from "../i18n/messages/fileRefusals";
import { meshMessages } from "../i18n/messages/mesh";

export const INTERFACE_TYPES = ["bonded"] as const;
export type InterfaceType = (typeof INTERFACE_TYPES)[number];

// The type's name in the current language, for display.
export function interfaceTypeLabel(type: InterfaceType): string {
  const labels: Record<InterfaceType, string> = {
    bonded: tr(geometryMessages).bonded,
  };
  return labels[type];
}

export interface BodyInterface {
  // 1-based, in (bodyA, bodyB) order — stable for a given geometry.
  id: number;
  // The two CAD bodies (1-based solid indices), bodyA < bodyB.
  bodyA: number;
  bodyB: number;
  // The shared CAD face ids (the tessellation's / mesh's 1-based face ids),
  // ascending.
  faceIds: number[];
  type: InterfaceType;
  // Set when the user removed the interface; absent, it joins the bodies.
  // Absent in every file saved before an interface could be removed.
  removed?: true;
  // The user's name for it (KOF-627), trimmed and never blank; absent, it is
  // named by its two bodies.
  name?: string;
}

// The interfaces of a tessellated geometry, or null when the tessellation
// cannot tell: an analysis saved before CAD face ids carries body ids but no
// face ids, so which faces are shared is unknown — not "none". A tessellation
// without body ids (saved before per-body ids) is a single body: no interfaces.
export function detectInterfaces(
  tessellation: StepTessellation | null,
): BodyInterface[] | null {
  if (!tessellation) return [];
  const { triangles, bodyIds, faceIds } = tessellation;
  if (!bodyIds) return [];
  if (!faceIds) return null;
  if (
    bodyIds.length !== triangles.length ||
    faceIds.length !== triangles.length
  )
    throw new Error(
      `Cannot detect interfaces: ${triangles.length} triangles but ` +
        `${bodyIds.length} body ids and ${faceIds.length} face ids`,
    );

  // CAD face → the bodies that own it.
  const owners = new Map<number, Set<number>>();
  for (let t = 0; t < triangles.length; t++) {
    let set = owners.get(faceIds[t]);
    if (!set) {
      set = new Set();
      owners.set(faceIds[t], set);
    }
    set.add(bodyIds[t]);
  }

  // Body pair → the faces they share.
  const byPair = new Map<string, { a: number; b: number; faces: number[] }>();
  for (const [faceId, bodies] of owners) {
    if (bodies.size < 2) continue;
    // A face bounds at most two solids; more owners means the tessellation's
    // ids are inconsistent, and guessing a pair would invent an interface.
    if (bodies.size > 2)
      throw new Error(
        `Cannot detect interfaces: CAD face ${faceId} is owned by ` +
          `${bodies.size} bodies (${[...bodies].join(", ")}) — a face bounds at most two`,
      );
    const [a, b] = [...bodies].sort((x, y) => x - y);
    const key = `${a}:${b}`;
    let entry = byPair.get(key);
    if (!entry) {
      entry = { a, b, faces: [] };
      byPair.set(key, entry);
    }
    entry.faces.push(faceId);
  }

  return [...byPair.values()]
    .sort((p, q) => p.a - q.a || p.b - q.b)
    .map((p, i) => ({
      id: i + 1,
      bodyA: p.a,
      bodyB: p.b,
      faceIds: p.faces.sort((x, y) => x - y),
      type: "bonded" as const,
    }));
}

export function interfaceBodies(
  i: { bodyA: number; bodyB: number },
  properties: Property[],
): string {
  return `${solidName(properties, i.bodyA)} ↔ ${solidName(properties, i.bodyB)}`;
}

// What the app calls an interface: the user's name, or its two bodies.
export function interfaceLabel(
  i: { bodyA: number; bodyB: number; name?: string },
  properties: Property[],
): string {
  return i.name ?? interfaceBodies(i, properties);
}

// An interface between two regions of one body (KOF-257): the cut of a body
// split. The regions are connected there by construction, so it is not
// something the user sets up — it is kept off the interface list.
export function isInternalInterface(
  i: BodyInterface,
  properties: Property[],
): boolean {
  return sameBody(properties, i.bodyA, i.bodyB);
}

// The interfaces the user sets up and sees: not removed (KOF-541), and not
// the cut between two regions of one body (KOF-257), which joins them by
// construction.
export function listedInterfaces(
  interfaces: BodyInterface[] | null,
  properties: Property[],
): BodyInterface[] {
  return (interfaces ?? []).filter(
    (i) => !i.removed && !isInternalInterface(i, properties),
  );
}

function suppressedIds(properties: Property[]): Set<number> {
  return new Set(
    properties.filter((p) => isCadBody(p) && p.suppressed).map((p) => p.id),
  );
}

// An interface takes part in the analysis only while both its bodies do.
export function isInterfaceActive(
  i: BodyInterface,
  properties: Property[],
): boolean {
  const off = suppressedIds(properties);
  return !off.has(i.bodyA) && !off.has(i.bodyB);
}

// The ids of the interfaces the user removed, ascending.
export function removedInterfaceIds(
  interfaces: BodyInterface[] | null,
): number[] {
  return (interfaces ?? []).filter((i) => i.removed).map((i) => i.id);
}

// The interfaces removed after the mesh was made: the mesh still joins their
// bodies, so it is not the model and must be made again before a solve.
export function removedAfterMesh(
  interfaces: BodyInterface[] | null,
  meshRemovedInterfaceIds: number[],
  hasMesh: boolean,
): BodyInterface[] {
  if (!hasMesh || !interfaces) return [];
  const atMesh = new Set(meshRemovedInterfaceIds);
  return interfaces.filter((i) => i.removed && !atMesh.has(i.id));
}

// The pre-flight line for a mesh that still joins removed interfaces, or null.
export function interfaceMismatchMessage(
  removed: BodyInterface[],
  properties: Property[],
): string | null {
  if (removed.length === 0) return null;
  return tr(meshMessages).removedAfterMesh(
    removed.map((i) => interfaceLabel(i, properties)).join(", "),
  );
}

// The regions of the bodies that share no active, unremoved interface with any
// other body and that no tie joins to one (`tied`: the regions each tie joins,
// tiedBodies in lib/tie.ts): nothing bonds them to the rest, so they float
// unless a support holds them. A body's own regions are connected at their cuts, but that does
// not hold the body to anything else. Empty for a single-body model (nothing to
// bond to), and when the interfaces are unknown (null) — a flag there would be
// a guess.
export function unconnectedBodies(
  interfaces: BodyInterface[] | null,
  properties: Property[],
  tied: readonly (readonly number[])[],
): number[] {
  if (interfaces === null) return [];
  const active = properties.filter((p) => isCadBody(p) && !p.suppressed);
  if (new Set(active.map(bodyOf)).size < 2) return [];
  const bodyOfSolid = new Map(active.map((p) => [p.id, bodyOf(p)]));
  const connected = new Set<number>();
  for (const i of interfaces) {
    if (i.removed || !isInterfaceActive(i, properties)) continue;
    const bodyA = bodyOfSolid.get(i.bodyA);
    const bodyB = bodyOfSolid.get(i.bodyB);
    if (bodyA === undefined || bodyB === undefined || bodyA === bodyB) continue;
    connected.add(bodyA);
    connected.add(bodyB);
  }
  for (const regions of tied) {
    const bodies = new Set(
      regions.flatMap((id) => {
        const body = bodyOfSolid.get(id);
        return body === undefined ? [] : [body];
      }),
    );
    if (bodies.size < 2) continue;
    for (const body of bodies) connected.add(body);
  }
  return active
    .filter((p) => !connected.has(bodyOf(p)))
    .map((p) => p.id)
    .sort((a, b) => a - b);
}

// Restore the interfaces of a saved analysis: the list is re-detected from the
// saved tessellation and must match what was saved — the user's per-interface
// type, its name and whether they removed it are all the file adds. A mismatch means the file was edited
// or its geometry changed underneath it, so it is refused rather than guessed.
// `saved` is undefined for files written before interfaces existed: they were
// all bonded, which is what detection yields.
export function restoreInterfaces(
  tessellation: StepTessellation | null,
  saved: unknown,
): BodyInterface[] | null {
  const detected = detectInterfaces(tessellation);
  if (saved === undefined) return detected;
  if (!Array.isArray(saved))
    throw new Error(
      tr(fileRefusalMessages).notArray("interfaces", typeof saved),
    );
  if (detected === null)
    throw new Error(tr(fileRefusalMessages).interfacesNoCadIds);
  if (saved.length !== detected.length)
    throw new Error(
      tr(fileRefusalMessages).interfaceCount(saved.length, detected.length),
    );
  return detected.map((d, k) => {
    const raw: unknown = saved[k];
    if (typeof raw !== "object" || raw === null)
      throw new Error(tr(fileRefusalMessages).interfaceNotObject(k + 1));
    const entry = raw as Record<string, unknown>;
    const faces = entry.faceIds;
    const sameFaces =
      Array.isArray(faces) &&
      faces.length === d.faceIds.length &&
      faces.every((f, j) => f === d.faceIds[j]);
    if (entry.bodyA !== d.bodyA || entry.bodyB !== d.bodyB || !sameFaces)
      throw new Error(
        tr(fileRefusalMessages).interfaceMismatch(
          k + 1,
          d.bodyA,
          d.bodyB,
          d.faceIds.join(", "),
        ),
      );
    if (!INTERFACE_TYPES.includes(entry.type as InterfaceType))
      throw new Error(
        tr(fileRefusalMessages).interfaceType(k + 1, String(entry.type)),
      );
    if (entry.removed !== undefined && entry.removed !== true)
      throw new Error(
        tr(fileRefusalMessages).interfaceRemoved(k + 1, String(entry.removed)),
      );
    if (
      entry.name !== undefined &&
      (typeof entry.name !== "string" || entry.name.trim() === "")
    )
      throw new Error(
        tr(fileRefusalMessages).interfaceName(
          k + 1,
          JSON.stringify(entry.name) ?? String(entry.name),
        ),
      );
    return {
      ...d,
      type: entry.type as InterfaceType,
      ...(entry.removed === true ? { removed: true as const } : {}),
      ...(typeof entry.name === "string" ? { name: entry.name.trim() } : {}),
    };
  });
}

// Restore which interfaces a saved mesh has open. Every id must name one of
// the file's removed interfaces: a removal is for good, so a mesh open where
// the file joins the bodies means the file was edited. A file written before
// interfaces could be removed (undefined) has a mesh that joins them all.
export function restoreMeshRemovedInterfaces(
  interfaces: BodyInterface[] | null,
  saved: unknown,
): number[] {
  if (saved === undefined) return [];
  if (!Array.isArray(saved))
    throw new Error(
      tr(fileRefusalMessages).notArray("meshRemovedInterfaceIds", typeof saved),
    );
  const ids = new Set(removedInterfaceIds(interfaces));
  return saved.map((id: unknown) => {
    if (typeof id !== "number" || !ids.has(id))
      throw new Error(
        tr(fileRefusalMessages).meshRemovedInterfaceUnknown(String(id)),
      );
    return id;
  });
}
