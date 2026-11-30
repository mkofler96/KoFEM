// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The thin-wall warning (KOF-274) advises quadratic elements or a shell; a
// model with contact takes neither, so there it advises the one remedy left,
// a finer mesh across the wall (KOF-504).

import { describe, expect, test } from "bun:test";
import { thinWallMessage } from "../../src/lib/solve/thinWall";

const finding = {
  bodyId: 2,
  thickness: 3,
  elementsThrough: 2,
  curved: false,
};

describe("the thin-wall warning", () => {
  test("without contact it advises quadratic elements or a shell", () => {
    expect(thinWallMessage(finding, false)).toBe(
      "Thin wall on body 2: about 2.0 linear elements across 3.0 mm — results may be far too stiff. Use quadratic elements (Mesh panel) or set the body to Shell.",
    );
  });

  test("with contact it advises neither, and a finer mesh instead", () => {
    const message = thinWallMessage(finding, true);
    expect(message).toStartWith(
      "Thin wall on body 2: about 2.0 linear elements across 3.0 mm — results may be far too stiff.",
    );
    expect(message).not.toMatch(/Use quadratic|set the body to Shell/);
    expect(message).toContain("refine the mesh across the wall");
  });
});
