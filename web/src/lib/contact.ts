// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Frictionless contact between two picked surfaces (KOF-485): the surfaces
// are not connected, carry load where they touch under the load, and
// separate where they pull apart. Small sliding on linear-elastic solids,
// solved in Rust by dual mortar contact with a primal–dual active set
// (crates/kofem-fem/src/contact.rs). The solve makes the finer surface the
// slave side.

// The result fields of a contact solve: the pressure on the slave nodes, and
// whether each touches (1) or is apart (0). Zero on every other node, where
// nothing presses.
export const CONTACT_FIELDS = ["Contact pressure", "Contact status"] as const;
export type ContactField = (typeof CONTACT_FIELDS)[number];
export const [CONTACT_PRESSURE] = CONTACT_FIELDS;

export function isContactField(field: string): field is ContactField {
  return (CONTACT_FIELDS as readonly string[]).includes(field);
}

// One contact connection: its name and the faces of its two surfaces, as
// node ids.
export interface ContactDefinition {
  name: string;
  facesA: { nodeIds: number[] }[];
  facesB: { nodeIds: number[] }[];
}

// What a contact solve found on the slave side of every contact: one entry
// per slave node.
export interface ContactResult {
  nodeIds: number[];
  // Contact pressure (force per area, ≥ 0 pressing).
  pressure: Float64Array;
  // Gap along the surface normal (≥ 0 apart).
  gap: Float64Array;
  // 1 where the surfaces touch, 0 where they are apart.
  closed: Uint8Array;
  // The area each node's pressure acts on.
  area: Float64Array;
  // The contact each node's condition belongs to, as an index into the
  // solve's contacts; from their count on, contacts the solve grew where
  // bodies met outside the picked surfaces. A node on an edge two contacts
  // share holds one condition and is named once.
  contactIndex: Uint32Array;
  // Total normal force across every contact.
  force: number;
  // Active-set iterations until the touching nodes stopped changing.
  iterations: number;
}

// What the contact at `index` in the solve's contacts carried: its slave
// nodes, how many of them touch, the normal force over them and the highest
// pressure on any of them. Each node counts in the one contact whose
// condition it holds, so the contacts' forces add up to the total.
export function contactSummaryOf(
  index: number,
  result: ContactResult,
): { touching: number; total: number; force: number; peak: number } {
  let touching = 0;
  let total = 0;
  let force = 0;
  let peak = 0;
  result.contactIndex.forEach((contact, node) => {
    if (contact !== index) return;
    total++;
    touching += result.closed[node];
    force += result.pressure[node] * result.area[node];
    peak = Math.max(peak, result.pressure[node]);
  });
  return { touching, total, force, peak };
}
