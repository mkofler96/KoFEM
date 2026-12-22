// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The bodies a contact holds (KOF-664): as a tie does (KOF-627), a contact
// between two bodies keeps the tree and the Body panel from calling them
// unbonded, and contact between all bodies holds every body solved as a
// solid, meshed or not. A shell or beam body, which general contact does
// not take, is not held by it.

import { describe, expect, test } from "bun:test";
import { contactBodies } from "../../src/lib/contact";

// Body 1 on nodes 1–4, body 2 on nodes 5–8, body 3 a shell on 9–11; body
// 4 a solid not meshed yet.
const elements = [
  { nodeIds: [1, 2, 3, 4], propertyId: 1 },
  { nodeIds: [5, 6, 7, 8], propertyId: 2 },
  { nodeIds: [9, 10, 11], propertyId: 3 },
];
const properties = [
  { id: 1, discretization: "solid" as const },
  { id: 2 },
  { id: 3, discretization: "shell" as const },
  { id: 4, discretization: "solid" as const },
];

const contact = (facesA: number[][], facesB: number[][]) => ({
  facesA: facesA.map((nodeIds) => ({ nodeIds })),
  facesB: facesB.map((nodeIds) => ({ nodeIds })),
});

describe("the bodies a contact holds", () => {
  test("are the bodies of its two surfaces", () => {
    expect(
      contactBodies(
        [contact([[1, 2, 3]], [[5, 6, 7]])],
        null,
        elements,
        properties,
      ),
    ).toEqual([[1, 2]]);
  });

  test("are one body for a contact within it", () => {
    expect(
      contactBodies(
        [contact([[1, 2, 3]], [[2, 3, 4]])],
        null,
        elements,
        properties,
      ),
    ).toEqual([[1]]);
  });

  test("are every solid body under contact between all bodies", () => {
    expect(
      contactBodies(
        [],
        { limit: null, finiteSliding: false },
        elements,
        properties,
      ),
    ).toEqual([[1, 2, 4]]);
  });

  test("are none without a contact", () => {
    expect(contactBodies([], null, elements, properties)).toEqual([]);
  });
});
