// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Results → Reactions says when the reactions do not balance the load
// (KOF-627): every solve path now takes the force of contact, ties and
// couplings out of the reactions, so an imbalance is named by the one cause
// the result shows, the stabilising springs of a body only contact holds,
// and is otherwise given as it is, without blaming what the model may not
// have.

import { describe, expect, test } from "bun:test";
import { balanceNote } from "../../src/lib/solve/reactions";

describe("the reactions' balance note", () => {
  test("names no tolerance, coupling or tie it cannot know of", () => {
    const note = balanceNote({
      balanced: false,
      offBy: "85.9",
      springs: false,
    });
    expect(note).toEqual({ kind: "offBy", amount: "85.9" });
  });

  test("names the stabilising springs where they hold a share", () => {
    const note = balanceNote({ balanced: false, offBy: "2.1", springs: true });
    expect(note).toEqual({ kind: "springs", amount: "2.1" });
  });

  test("says balanced when it is", () => {
    expect(balanceNote({ balanced: true, offBy: "0", springs: true })).toEqual({
      kind: "balanced",
    });
  });
});
