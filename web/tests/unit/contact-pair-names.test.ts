// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A contact error names the contact as the user does (KOF-627): the Rust
// module numbers the pairs from 0, the app names them "Contact 1" and up.

import { describe, expect, test } from "bun:test";
import { namedContactPairs } from "../../src/lib/solve/contactRun";

const names = ["Contact 1", "Bolt seat"];

describe("a contact error", () => {
  test("names the contact it is about", () => {
    expect(
      namedContactPairs(
        "contact: contact pair 0: supports hold both surfaces along the contact normal",
        names,
      ),
    ).toBe(
      'contact: contact "Contact 1": supports hold both surfaces along the contact normal',
    );
  });

  test("names both contacts of a pair of them", () => {
    expect(
      namedContactPairs(
        "contact: contact pairs 0 and 1 both press the face of nodes 3, 4, 5",
        names,
      ),
    ).toBe(
      'contact: contacts "Contact 1" and "Bolt seat" both press the face of nodes 3, 4, 5',
    );
  });

  test("calls a contact the solve added one", () => {
    expect(namedContactPairs("contact pair 2: no overlap", names)).toBe(
      "a contact the solve added where the bodies meet: no overlap",
    );
  });

  test("leaves other errors as they are", () => {
    expect(namedContactPairs("no contact pair is given", names)).toBe(
      "no contact pair is given",
    );
  });
});
