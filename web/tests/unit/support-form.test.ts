// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the forms for a new and an existing support make of their boxes and
// value (KOF-620): a support that holds no direction is refused.

import { describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { parseSupport, withoutRotations } =
  await import("../../src/components/panel/supportForm");

function parse(ticked: number[], value = "0") {
  const errors: string[] = [];
  const support = parseSupport(
    [0, 1, 2, 3, 4, 5].map((dof) => ticked.includes(dof)),
    value,
    (message) => errors.push(message),
  );
  return { support, errors };
}

describe("the directions and value of a support form (KOF-620)", () => {
  test("the ticked directions are held at the value", () => {
    expect(parse([0, 2], "0.5")).toEqual({
      support: { dofs: [0, 2], value: 0.5 },
      errors: [],
    });
  });

  test("no direction ticked is refused", () => {
    expect(parse([])).toEqual({
      support: null,
      errors: ["Constrain at least one DOF"],
    });
  });

  test("a rotation alone is a support", () => {
    expect(parse([3]).support).toEqual({ dofs: [3], value: 0 });
  });

  test("a value that is no finite number is refused", () => {
    expect(parse([0], "")).toEqual({
      support: null,
      errors: ["Prescribed displacement must be a finite number"],
    });
  });
});

describe("the boxes of a form that stops offering rotations (KOF-620)", () => {
  test("the rotations are unticked and the translations kept", () => {
    expect(withoutRotations([true, false, true, true, true, false])).toEqual([
      true,
      false,
      true,
      false,
      false,
      false,
    ]);
  });
});
