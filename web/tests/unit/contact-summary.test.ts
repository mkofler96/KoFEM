// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What each contact carried in a solve (KOF-592): a node on an edge two
// contacts share holds one contact condition, so its force is counted in
// that contact only, and the contacts' forces add up to the total.

import { describe, expect, test } from "bun:test";
import { contactSummaryOf, type ContactResult } from "../../src/lib/contact";

// Two contacts meeting at node 5: it is a slave node of contact 0 and a
// master of contact 1, and holds contact 0's condition. Node 9 is on a face
// contact 1 grew over, outside its picked surfaces; node 11 on a contact the
// solve grew where no contact was picked.
const result: ContactResult = {
  nodeIds: [2, 5, 6, 7, 9, 11],
  pressure: new Float64Array([1, 4, 2, 3, 0.5, 7]),
  gap: new Float64Array([0, 0, 0, 0, 0, 0]),
  closed: new Uint8Array([1, 1, 1, 1, 0, 1]),
  area: new Float64Array([1, 10, 1, 1, 2, 1]),
  contactIndex: new Uint32Array([0, 0, 1, 1, 1, 2]),
  force: 1 + 40 + 2 + 3 + 1 + 7,
  iterations: 2,
};

describe("contactSummaryOf (KOF-592)", () => {
  test("counts a shared-edge node in the contact whose condition it holds", () => {
    expect(contactSummaryOf(0, result)).toEqual({
      touching: 2,
      total: 2,
      force: 41,
      peak: 4,
    });
  });

  test("leaves the shared-edge node out of the other contact", () => {
    expect(contactSummaryOf(1, result)).toEqual({
      touching: 2,
      total: 3,
      force: 6,
      peak: 3,
    });
  });

  test("the picked contacts and the grown one add up to the total force", () => {
    const sum = [0, 1, 2]
      .map((index) => contactSummaryOf(index, result).force)
      .reduce((a, b) => a + b, 0);
    expect(sum).toBe(result.force);
  });
});
