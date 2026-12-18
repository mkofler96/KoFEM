// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A tie that can tie nothing is refused before the solve, with its reason
// (KOF-627): the same faces picked as both surfaces, or Surface B left empty
// on faces that lie on one body only (an interface the bodies no longer
// share, say, once it was removed). A tie whose one pick lies on an
// interface two bodies share still splits it between them.

import { describe, expect, test } from "bun:test";
import { tiedBodies, tieRefusal, type TieDefinition } from "../../src/lib/tie";

// Two tetrahedra: body 1 on nodes 1–4, body 2 on nodes 3–6; nodes 3 and 4
// are on both (a shared interface edge).
const elements = [
  { nodeIds: [1, 2, 3, 4], propertyId: 1 },
  { nodeIds: [3, 4, 5, 6], propertyId: 2 },
];

const tie = (facesA: number[][], facesB: number[][]): TieDefinition => ({
  name: "Tie 1",
  facesA: facesA.map((nodeIds) => ({ nodeIds })),
  facesB: facesB.map((nodeIds) => ({ nodeIds })),
  extent: "full",
  searchDistance: 0,
  method: "mpc",
});

describe("a tie that ties nothing", () => {
  test("is refused when both surfaces are the same faces", () => {
    expect(tieRefusal([tie([[1, 2, 3]], [[1, 2, 3]])], elements)).toBe(
      'Tie "Tie 1" has the same faces as Surface A and Surface B, so it ties nothing. Pick Surface B on the other body.',
    );
  });

  test("is refused when Surface B is empty and Surface A is on one body", () => {
    expect(tieRefusal([tie([[1, 2, 3]], [])], elements)).toBe(
      'Tie "Tie 1" has Surface B empty, so it splits Surface A between the two bodies that meet on it, but Surface A lies on one body only. Pick Surface B on the other body.',
    );
  });

  test("is refused when Surface A is empty", () => {
    expect(tieRefusal([tie([], [[4, 5, 6]])], elements)).toBe(
      'Tie "Tie 1" has no faces on Surface A. Pick its faces, or delete the tie.',
    );
  });
});

describe("a tie that ties something", () => {
  test("is not refused for two surfaces on two bodies", () => {
    expect(tieRefusal([tie([[1, 2]], [[5, 6]])], elements)).toBeNull();
  });

  test("is not refused for one pick across an interface two bodies meet on", () => {
    expect(tieRefusal([tie([[1, 2, 5, 6]], [])], elements)).toBeNull();
  });
});

// The bodies a tie holds together, which the tree and the Body panel then
// do not call unbonded; a tie that ties nothing holds none.
describe("the bodies a tie joins", () => {
  test("are the bodies of its two surfaces", () => {
    expect(tiedBodies([tie([[1, 2]], [[5, 6]])], elements)).toEqual([[1, 2]]);
  });

  test("are none for a tie that ties nothing", () => {
    expect(tiedBodies([tie([[1, 2, 3]], [[1, 2, 3]])], elements)).toEqual([[]]);
  });
});
