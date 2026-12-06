// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The DOF mask of a kinematic coupling in the Rust module's Couplings
// (crates/kofem-wasm): bits 0..5 name the six DOFs (u, v, w, θx, θy, θz).
// A mask with any other bit set is refused, never cut down to its low six
// bits (KOF-415).

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

// The `mpc` code of a kinematic (RBE2) coupling.
const KINEMATIC = 2;

// One kinematic coupling from reference vertex 0 to vertices 1..3.
const kinematic = (mask) =>
  new fem.Couplings(
    Uint32Array.from([0]),
    Uint32Array.from([0, 3]),
    Uint32Array.from([1, 2, 3]),
    Int32Array.from([KINEMATIC]),
    Uint32Array.from([mask]),
    new Float64Array(0),
    0,
  );

describe("a kinematic coupling's DOF mask", () => {
  test.each([0x01, 0x07, 0x3f])("%i is taken", (mask) => {
    expect(() => kinematic(mask).free()).not.toThrow();
  });

  test.each([0x40, 0x41, 0x7f, 0x100])(
    "%i, with a bit above the six DOFs, is refused",
    (mask) => {
      expect(() => kinematic(mask)).toThrow("bits 0..5");
    },
  );
});
