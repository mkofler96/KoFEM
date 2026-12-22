// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A support holds each of its directions at a value of its own, such as
// (Ux, Uy, Uz) = (0.5, 0.1, 0.6): the constraints it hands the solve carry the
// value of their direction (KOF-620).

import { describe, expect, test } from "bun:test";
import { rebuildConstraints } from "../../src/store/boundaryRebuild";
import type { NamedBcGroup } from "../../src/store/boundaryGroups";

const moved: NamedBcGroup = {
  id: 1,
  name: "Moved",
  dofs: [0, 1, 2],
  values: [0.5, 0.1, 0.6],
  faces: [{ id: 1, label: "Face 1", nodeIds: [4, 5] }],
};

describe("the constraints of a support with a value per direction", () => {
  test("each direction is held at its own value", () => {
    expect(
      rebuildConstraints([moved]).map((c) => [
        c.nodeId,
        c.dof,
        c.prescribedValue,
      ]),
    ).toEqual([
      [4, 0, 0.5],
      [4, 1, 0.1],
      [4, 2, 0.6],
      [5, 0, 0.5],
      [5, 1, 0.1],
      [5, 2, 0.6],
    ]);
  });

  test("a support whose values do not match its directions is refused", () => {
    expect(() =>
      rebuildConstraints([{ ...moved, values: [0.5, 0.1] }]),
    ).toThrow('Support "Moved" holds 3 directions but has 2 values');
  });
});
