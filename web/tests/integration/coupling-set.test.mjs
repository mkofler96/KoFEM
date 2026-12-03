// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The coupling-set plumbing in src/lib/shellize.ts on a hand-built set, so each
// rule of dropCouplingsOnFixedNodes is pinned without building a model: the
// coupled solve runs this function, and it is the only copy of these rules.

import { describe, expect, test } from "bun:test";
import {
  concatCouplings,
  dropCouplingsOnFixedNodes,
} from "../../src/lib/shellize.ts";

const DISTRIBUTING = 0;
const KINEMATIC = 2;
const FOOTPRINT = 3;

// Reference 10 (distributing) and 11 (kinematic) with unit weights, then
// reference 12 (footprint) with interpolation weights.
function threeCouplings() {
  return concatCouplings(
    {
      ref: [10, 11],
      offsets: [0, 3, 6],
      solid: [1, 2, 3, 4, 5, 6],
      mpc: [DISTRIBUTING, KINEMATIC],
    },
    {
      ref: [12],
      offsets: [0, 2],
      solid: [7, 8],
      mpc: [FOOTPRINT],
      weights: [0.25, 0.75],
    },
  );
}

describe("dropCouplingsOnFixedNodes", () => {
  test("drops a fixed distributing reference and keeps a fixed kinematic one", () => {
    const kept = dropCouplingsOnFixedNodes(threeCouplings(), [6 * 10, 6 * 11]);
    expect(kept.ref).toEqual([11, 12]);
    expect(kept.offsets).toEqual([0, 3, 5]);
    expect(kept.solid).toEqual([4, 5, 6, 7, 8]);
    expect(kept.mpc).toEqual([KINEMATIC, FOOTPRINT]);
  });

  test("keeps the surviving partners' weights and DOF masks", () => {
    const kept = dropCouplingsOnFixedNodes(threeCouplings(), [6 * 10]);
    expect(kept.weights).toEqual([1, 1, 1, 0.25, 0.75]);
    expect(kept.dofMask).toEqual([0x3f, 0x3f]);
  });

  test("any fixed component fixes the node", () => {
    const kept = dropCouplingsOnFixedNodes(threeCouplings(), [6 * 10 + 4]);
    expect(kept.ref).toEqual([11, 12]);
  });

  test("refuses a fixed footprint node, which would cut the transition", () => {
    expect(() =>
      dropCouplingsOnFixedNodes(threeCouplings(), [6 * 12 + 2]),
    ).toThrow(/transition node is prescribed/);
  });
});
