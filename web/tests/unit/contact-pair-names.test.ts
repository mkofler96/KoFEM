// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A contact error names the contact as the user does (KOF-627). The Rust
// module numbers the pairs from 0 and says which ones the solve added; it
// sets them on the error as `contactPairs` and `contactPairsAdded`, with
// the reason as `contactPairReason`, and the app words the sentence.

import { describe, expect, test } from "bun:test";
import { contactPairRefusal } from "../../src/lib/solve/contactRun";

const names = ["Contact 1", "Bolt seat"];

const pairError = (pairs: number[], added: number[], reason: string) =>
  Object.assign(
    new Error(`contact: contact pair ${pairs.join(" and ")}: ${reason}`),
    {
      contactPairs: Uint32Array.from(pairs),
      contactPairsAdded: Uint8Array.from(added),
      contactPairReason: reason,
    },
  );

describe("a contact error", () => {
  test("names the contact it is about", () => {
    expect(
      contactPairRefusal(
        pairError(
          [0],
          [0],
          "supports hold both surfaces along the contact normal",
        ),
        names,
      ),
    ).toBe(
      'Contact "Contact 1": supports hold both surfaces along the contact normal',
    );
  });

  test("names both contacts of a pair of them", () => {
    expect(
      contactPairRefusal(
        pairError([0, 1], [0, 0], "both press one face"),
        names,
      ),
    ).toBe('Contacts "Contact 1" and "Bolt seat": both press one face');
  });

  test("says when the solve added the contact", () => {
    expect(contactPairRefusal(pairError([2], [1], "no overlap"), names)).toBe(
      "A contact the solve added where the bodies meet: no overlap",
    );
  });

  test("is no contact-pair error without the module's fields", () => {
    expect(
      contactPairRefusal(new Error("contact pair 0: x"), names),
    ).toBeNull();
  });

  test("names a picked pair the app did not give as an inconsistency", () => {
    expect(() => contactPairRefusal(pairError([5], [0], "x"), names)).toThrow(
      "contact pair 5",
    );
  });
});
