// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the forms for a new and an existing support make of their boxes and
// value (KOF-620). A support that holds no direction is refused, and a
// direction the form does not show is never part of it.

import { describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { parseSupport } =
  await import("../../src/components/panel/supportForm");

function parse(ticked: number[], offersRotations: boolean, value = "0") {
  const errors: string[] = [];
  const support = parseSupport(
    [0, 1, 2, 3, 4, 5].map((dof) => ticked.includes(dof)),
    offersRotations,
    value,
    (message) => errors.push(message),
  );
  return { support, errors };
}

describe("the directions and value of a support form (KOF-620)", () => {
  test("the ticked directions are held at the value", () => {
    expect(parse([0, 2], false, "0.5")).toEqual({
      support: { dofs: [0, 2], value: 0.5 },
      errors: [],
    });
  });

  test("no direction ticked is refused", () => {
    for (const offersRotations of [false, true])
      expect(parse([], offersRotations)).toEqual({
        support: null,
        errors: ["Constrain at least one DOF"],
      });
  });

  test("a rotation alone is a support where the form offers rotations", () => {
    expect(parse([3], true).support).toEqual({ dofs: [3], value: 0 });
  });

  test("a ticked rotation the form does not show holds nothing", () => {
    expect(parse([3, 4, 5], false)).toEqual({
      support: null,
      errors: ["Constrain at least one DOF"],
    });
    expect(parse([0, 3], false).support).toEqual({ dofs: [0], value: 0 });
  });

  test("a value that is no finite number is refused", () => {
    expect(parse([0], false, "")).toEqual({
      support: null,
      errors: ["Prescribed displacement must be a finite number"],
    });
  });
});
