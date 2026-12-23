// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// dropCouplingsOnFixedNodes in src/lib/shellize.ts on a hand-built set. The
// rule lives in Rust (CouplingSet::drop_on_fixed_nodes, tested in
// crates/kofem-shellize/tests/stages.rs); these tests pin that the app's call
// through the Rust module carries every array across and back, and that the
// refusal reaches the caller.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  concatCouplings,
  dropCouplingsOnFixedNodes,
} from "../../src/lib/shellize.ts";
import { loadFem } from "../support/wasm.mjs";

// The coupling-kind codes of crates/kofem-shellize CouplingKind.
const KIND = { distributing: 0, kinematic: 2, footprint: 3 };
const ALL_DOFS = 0x3f;

// Reference 10 (distributing) and 11 (kinematic) with unit weights, then
// reference 12 (footprint) with interpolation weights.
function threeCouplings() {
  return concatCouplings(
    {
      ref: [10, 11],
      offsets: [0, 3, 6],
      solid: [1, 2, 3, 4, 5, 6],
      mpc: [KIND.distributing, KIND.kinematic],
      weights: [1, 1, 1, 1, 1, 1],
      dofMask: [ALL_DOFS, ALL_DOFS],
    },
    {
      ref: [12],
      offsets: [0, 2],
      solid: [7, 8],
      mpc: [KIND.footprint],
      weights: [0.25, 0.75],
      dofMask: [ALL_DOFS],
    },
  );
}

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

describe("dropCouplingsOnFixedNodes", () => {
  test("runs in the Rust module", () => {
    expect(typeof fem.dropCouplingsOnFixedNodes).toBe("function");
  });

  test("drops a fixed distributing reference and keeps a fixed kinematic one", () => {
    const kept = dropCouplingsOnFixedNodes(threeCouplings(), [6 * 10, 6 * 11]);
    expect(kept.ref).toEqual([11, 12]);
    expect(kept.offsets).toEqual([0, 3, 5]);
    expect(kept.solid).toEqual([4, 5, 6, 7, 8]);
    expect(kept.mpc).toEqual([KIND.kinematic, KIND.footprint]);
  });

  test("keeps the surviving partners' weights and DOF masks", () => {
    const kept = dropCouplingsOnFixedNodes(threeCouplings(), [6 * 10]);
    expect(kept.weights).toEqual([1, 1, 1, 0.25, 0.75]);
    expect(kept.dofMask).toEqual([ALL_DOFS, ALL_DOFS]);
  });

  test("refuses a fixed footprint node, which would cut the transition", () => {
    expect(() =>
      dropCouplingsOnFixedNodes(threeCouplings(), [6 * 12 + 2]),
    ).toThrow(/transition node is prescribed/);
  });

  test("refuses a set whose arrays disagree", () => {
    const broken = { ...threeCouplings(), dofMask: [ALL_DOFS] };
    expect(() => dropCouplingsOnFixedNodes(broken, [])).toThrow(
      /one kind and one DOF mask per reference/,
    );
  });
});
