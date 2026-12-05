// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Emscripten hands an uncaught C++ exception to JS as a bare heap pointer
// (issue #250); the pinned engine exports getExceptionMessage to decode it.
// A decoder that fails must say so rather than be swallowed (KOF-567).

import { describe, expect, test } from "bun:test";
import { describeError } from "../../src/lib/engineError.ts";

describe("describeError", () => {
  test("a C++ exception pointer is decoded to its type and what() text", () => {
    const decode = (ptr: number): [string, string] => {
      expect(ptr).toBe(12190840);
      return ["Standard_Failure", "BRep_API: command not done"];
    };
    expect(describeError(12190840, decode)).toBe(
      "Standard_Failure: BRep_API: command not done",
    );
  });

  test("an exception without what() text is named by its type", () => {
    expect(describeError(8, () => ["std::bad_alloc", ""])).toBe(
      "std::bad_alloc",
    );
  });

  test("a decoder that fails is reported with its own error", () => {
    const decode = (): [string, string] => {
      throw new RangeError("memory access out of bounds");
    };
    expect(describeError(42, decode)).toBe(
      "C++ exception at pointer 42, whose message could not be decoded: RangeError: memory access out of bounds",
    );
  });

  test("a number thrown before the engine has loaded is not taken for a C++ exception", () => {
    expect(describeError(7, null)).toBe(
      "A bare number, 7, was thrown before the engine had loaded",
    );
  });

  test("an Error keeps its name, message and stack", () => {
    const err = new TypeError("x is undefined");
    err.stack = "at solve (worker.ts:1)";
    expect(describeError(err, null)).toBe(
      "TypeError: x is undefined\nat solve (worker.ts:1)",
    );
  });
});
