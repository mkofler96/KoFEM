// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// One answer to "did the module crash, and how" (KOF-669), used for the text
// of the failure and for replacing the engine: the two cannot disagree.

import { expect, test } from "bun:test";
import { wasmCrash } from "../../src/lib/workerError.ts";

test.each(["unreachable", "memory access out of bounds", "a wording to come"])(
  "%p is a trap",
  (message) => {
    expect(wasmCrash(new WebAssembly.RuntimeError(message))).toBe("trap");
  },
);

test("an abort() of the engine is an abort, not a trap", () => {
  expect(wasmCrash(new WebAssembly.RuntimeError("Aborted(OOM)"))).toBe("abort");
});

test.each([new Error("unreachable"), "RuntimeError: unreachable", null])(
  "%p is no crash",
  (err) => {
    expect(wasmCrash(err)).toBeNull();
  },
);
