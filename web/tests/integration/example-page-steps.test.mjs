// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "build it yourself" steps on an example page follow the GUI: a mixed
// model sets each Shell body's element type, and a support or load on a face
// a shell collapsed to its edge is picked as an Edge, as the build picked it
// (KOF-396).

import { describe, expect, test } from "bun:test";
import { byHand } from "../../../examples/validation/lib/page.mjs";
import mixedCantilever from "../../../examples/validation/cases/mixed-cantilever.mjs";

const entry = (picks) => ({
  id: mixedCantilever.id,
  kind: "case",
  recipe: mixedCantilever.recipe,
  ...(picks ? { picks } : {}),
});

describe("the steps of a mixed shell/solid example", () => {
  const html = byHand(entry({ supports: ["face"], loads: ["edge"] }));

  test("set the free half to Shell and leave the clamped half Solid", () => {
    expect(html).toContain(
      "Set the body through (150, 10, 10) to Shell. Meshing measures the 10 mm wall",
    );
    expect(html).toContain("The body through (50, 10, 10) stays Solid.");
  });

  test("pick the clamp as a face and the tip load as an edge", () => {
    expect(html).toContain("on the face through (0, 5, 10).");
    expect(html).toContain("on the edge through (200, 5, 10).");
  });

  test("a case row without the build's picks is refused", () => {
    expect(() => byHand(entry(null))).toThrow(/picks/);
  });
});
