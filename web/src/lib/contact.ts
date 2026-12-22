// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Element, Property } from "../store/geometrySlice";

// Frictionless contact between two picked surfaces (KOF-485): the surfaces
// are not connected, carry load where they touch under the load, and
// separate where they pull apart, and may slide along each other. Solved in
// Rust by dual mortar contact with a primal–dual active set
// (crates/kofem-fem/src/contact.rs); a linear solve pairs each contact's
// surfaces once before loading, or anew on the displaced surfaces where it
// slides finitely (KOF-597, set per contact since KOF-613), and a
// large-deformation solve on the deformed surfaces
// (crates/kofem-fem/src/finite_contact.rs). The solve makes the finer
// surface the slave side.

// The result fields of a contact solve: the pressure on the slave nodes, and
// whether each touches (1) or is apart (0). Zero on every other node, where
// nothing presses.
export const CONTACT_FIELDS = ["Contact pressure", "Contact status"] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
export const [CONTACT_PRESSURE] = CONTACT_FIELDS;

export function isContactField(field: string): field is ContactField {
  return (CONTACT_FIELDS as readonly string[]).includes(field);
}

// One contact connection: its name, the faces of its two surfaces, as node
// ids, and whether a linear solve pairs them anew on the displaced surfaces
// (finite sliding) rather than once before loading.
export interface ContactDefinition {
  name: string;
  facesA: { nodeIds: number[] }[];
  facesB: { nodeIds: number[] }[];
  finiteSliding: boolean;
}

// General contact (KOF-502): contact between and within every solid body
// wherever their surfaces meet, with no surface picked. Opt-in, as it changes
// the result of every multi-body model; a boundary condition of its own
// (KOF-613). `limit`: how close two faces must be before the solve to be
// paired, in model units (mm); null for the default, 1 % of the model's
// bounding box diagonal. Faces further apart that pass through each other
// under the load are paired after the solve. `finiteSliding`: the pairs it
// finds slide finitely, as a picked contact can.
export interface GeneralContactSetting {
  limit: number | null;
  finiteSliding: boolean;
}

// The regions (property ids) each contact holds together, for the bodies
// a contact keeps from being unbonded (unconnectedBodies in
// lib/interfaces.ts), as a tie does: a picked contact the bodies of its two
// surfaces, and contact between all bodies every body solved as a solid,
// the bodies it acts on (KOF-664), from before the mesh on.
export function contactBodies(
  contacts: readonly Pick<ContactDefinition, "facesA" | "facesB">[],
  general: GeneralContactSetting | null,
  elements: readonly Pick<Element, "nodeIds" | "propertyId">[],
  properties: readonly Pick<Property, "id" | "discretization">[],
): number[][] {
  const bodiesOf = new Map<number, Set<number>>();
  for (const element of elements)
    for (const id of element.nodeIds) {
      let set = bodiesOf.get(id);
      if (!set) bodiesOf.set(id, (set = new Set()));
      set.add(element.propertyId);
    }
  const held = contacts.map(({ facesA, facesB }) => {
    const regions = new Set<number>();
    for (const face of [...facesA, ...facesB])
      for (const id of face.nodeIds)
        for (const body of bodiesOf.get(id) ?? []) regions.add(body);
    return [...regions].sort((first, second) => first - second);
  });
  if (general === null) return held;
  const solids = properties
    // A body nobody has set the discretization of is a solid (geometrySlice).
    .filter(
      ({ discretization }) =>
        discretization === undefined || discretization === "solid",
    )
    .map(({ id }) => id)
    .sort((first, second) => first - second);
  return [...held, solids];
}

// A typed candidate limit the store takes: a positive, finite length.
export function isContactLimit(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

// What general contact found besides the per-node results.
export interface GeneralContactReport {
  // The candidate limit the solve used (model units).
  limit: number;
  // Interfaces (picked contacts and found patches), and how many touch.
  interfaces: number;
  touchingInterfaces: number;
  // Candidate face pairs, and those left out because they would have put a
  // face on both sides of an interface.
  candidatePairs: number;
  leftOut: number;
  // Solves added after one where the surfaces passed through each other.
  rounds: number;
  // Bodies that overlap before loading: a node id of each body and the
  // largest overlap between them.
  overlaps: { nodeIds: [number, number]; depth: number }[];
  // Gaps narrower than the elements around them, one per interface: a node
  // id there, the middle of the gap, its width and the element size.
  narrowGaps: {
    nodeId: number;
    point: [number, number, number];
    width: number;
    elementSize: number;
  }[];
}

// What a contact solve found on the slave side of every contact: one entry
// per contact condition. A node holds one, or on an edge two contacts share
// one in each (KOF-591), so it can be named twice.
export interface ContactResult {
  nodeIds: number[];
  // Contact pressure (force per area, ≥ 0 pressing).
  pressure: Float64Array;
  // Gap along the surface normal (≥ 0 apart).
  gap: Float64Array;
  // 1 where the surfaces touch, 0 where they are apart.
  closed: Uint8Array;
  // The area each node's pressure is taken over: pressure × area is the
  // node's normal force.
  area: Float64Array;
  // Index of the contact holding each node's condition; grown contacts
  // follow the picked ones.
  contactIndex: Uint32Array;
  // The unit direction each node's condition holds it along, 3 per node:
  // the outward normal of the node's own surface, less what a support
  // holds. The condition pushes its node with −pressure·area·normal and the
  // other surface with the opposite; under large deformation, on the
  // deformed geometry.
  normal: Float64Array;
  // Total normal force across every contact.
  force: number;
  // Active-set iterations until the touching nodes stopped changing.
  iterations: number;
  // What general contact found; null when it was off.
  general: GeneralContactReport | null;
  // Under large deformation, the body only contact holds whose weak
  // stabilising springs hold the largest share of its load at the solution;
  // null where they hold nothing.
  stabilisation: ContactStabilisation | null;
}

// A body only contact holds, by a node id of it, and the share of its load
// the weak springs that stabilise its solve hold at the solution: at most
// `limit` (KOF-597), or the solve is refused.
export interface ContactStabilisation {
  nodeId: number;
  share: number;
  limit: number;
}

export interface ContactSummary {
  touching: number;
  total: number;
  force: number;
  peak: number;
}

// What the contact conditions `counts` picks (by their contact's index in
// the solve) carried: their slave nodes, how many of them touch, the normal
// force over them and the highest pressure on any of them.
export function contactSummaryWhere(
  result: ContactResult,
  counts: (contact: number) => boolean,
): ContactSummary {
  let touching = 0;
  let total = 0;
  let force = 0;
  let peak = 0;
  result.contactIndex.forEach((contact, node) => {
    if (!counts(contact)) return;
    total++;
    touching += result.closed[node];
    force += result.pressure[node] * result.area[node];
    peak = Math.max(peak, result.pressure[node]);
  });
  return { touching, total, force, peak };
}

// What the contact at `index` in the solve's contacts carried.
export function contactSummaryOf(
  index: number,
  result: ContactResult,
): ContactSummary {
  return contactSummaryWhere(result, (contact) => contact === index);
}
