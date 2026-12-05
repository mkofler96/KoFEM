// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The thin-wall warning (KOF-274) advises quadratic elements or a shell; a
// model with contact takes neither, so there it advises the one remedy left,
// a finer mesh across the wall (KOF-504).

import { describe, expect, test } from "bun:test";
import {
  thinWallFindings,
  thinWallMessage,
  thinWallWarnings,
} from "../../src/lib/solve/thinWall";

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

// A check that failed must not read as "no thin walls" (KOF-567): the user
// would lose the warning exactly when the walls give too-stiff results.
describe("the thin-wall check result", () => {
  // The cause is a defect in KoFEM, which the user cannot fix; what they can
  // act on is that the walls went unchecked and how to stay safe without it.
  test("a failed check says the walls went unchecked and what to do", () => {
    expect(thinWallWarnings({ status: "failed" }, false)).toEqual([
      "Wall thickness could not be checked, so a wall too thin for linear elements would not be flagged. To be safe, use quadratic elements (Mesh panel), and please report this problem.",
    ]);
  });

  test("with contact it advises a finer mesh, which contact allows", () => {
    const [warning] = thinWallWarnings({ status: "failed" }, true);
    expect(warning).not.toMatch(/use quadratic elements/);
    expect(warning).toContain("refine the mesh across thin walls");
  });

  test("a finished check warns once per finding", () => {
    expect(
      thinWallWarnings({ status: "done", findings: [finding] }, false),
    ).toEqual([thinWallMessage(finding, false)]);
    expect(thinWallWarnings({ status: "done", findings: [] }, false)).toEqual(
      [],
    );
  });

  test("surface triangles without a face id each are refused", () => {
    expect(() =>
      thinWallFindings({
        nodes: [],
        elements: [],
        properties: [],
        surfaceTriangles: [
          [1, 2, 3],
          [2, 3, 4],
        ],
        surfaceFaceIds: [1],
        elementOrder: 1,
      }),
    ).toThrow("2 surface triangles but 1 CAD face ids");
  });
});
