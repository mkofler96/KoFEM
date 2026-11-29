// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import { parseStartPanel } from "../../src/lib/startPanel";

// The start screen reads the generated start-panel list (KOF-529) and refuses
// one it cannot draw, rather than showing a partial panel.

describe("parseStartPanel", () => {
  test("reads the sections and their examples", () => {
    expect(
      parseStartPanel({
        sections: [
          {
            id: "nafems",
            examples: [{ id: "nafems-le1", name: "LE1: Elliptic Membrane" }],
          },
        ],
      }),
    ).toEqual([
      {
        id: "nafems",
        examples: [{ id: "nafems-le1", name: "LE1: Elliptic Membrane" }],
      },
    ]);
  });

  test("refuses a list without sections", () => {
    expect(() => parseStartPanel({})).toThrow(
      "the start-panel list has no sections",
    );
  });

  test("refuses an unknown section", () => {
    expect(() =>
      parseStartPanel({ sections: [{ id: "favourites", examples: [] }] }),
    ).toThrow('sections[0] has unknown id "favourites"');
  });

  test("refuses an example without a name", () => {
    expect(() =>
      parseStartPanel({
        sections: [{ id: "showcases", examples: [{ id: "mbb-beam-topopt" }] }],
      }),
    ).toThrow("sections[0].examples[0] needs a string id and name");
  });
});
