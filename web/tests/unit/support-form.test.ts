// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the forms for a new and an existing support make of their boxes and
// values (KOF-620): each ticked direction is held at the value typed beside
// it, and a support that holds no direction is refused.

import { describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { onlyShown, parseSupport } =
  await import("../../src/components/panel/supportForm");

// Ticked directions with the value typed beside each; the others show "0".
function parse(ticked: Record<number, string>) {
  const errors: string[] = [];
  const support = parseSupport(
    [0, 1, 2, 3, 4, 5].map((dof) => dof in ticked),
    [0, 1, 2, 3, 4, 5].map((dof) => ticked[dof] ?? "0"),
    (message) => errors.push(message),
  );
  return { support, errors };
}

describe("the directions and values of a support form (KOF-620)", () => {
  test("each ticked direction is held at its own value", () => {
    expect(parse({ 0: "0.5", 1: "0.1", 2: "0.6" })).toEqual({
      support: { dofs: [0, 1, 2], values: [0.5, 0.1, 0.6] },
      errors: [],
    });
  });

  test("no direction ticked is refused", () => {
    expect(parse({})).toEqual({
      support: null,
      errors: ["Constrain at least one DOF"],
    });
  });

  test("a rotation alone is a support", () => {
    expect(parse({ 3: "0" }).support).toEqual({ dofs: [3], values: [0] });
  });

  test("a ticked value that is no finite number is refused", () => {
    expect(parse({ 0: "0", 1: "" })).toEqual({
      support: null,
      errors: ["Prescribed displacement must be a finite number"],
    });
  });

  test("the value beside an unticked box is not read", () => {
    const errors: string[] = [];
    expect(
      parseSupport(
        [true, false, false, false, false, false],
        ["0.2", "abc", "", "0", "0", "0"],
        (message) => errors.push(message),
      ),
    ).toEqual({ dofs: [0], values: [0.2] });
    expect(errors).toEqual([]);
  });
});

describe("the boxes of a form that stops offering rotations (KOF-620)", () => {
  test("the rotations are unticked and the translations kept", () => {
    expect(
      onlyShown([true, false, true, true, true, false], [0, 1, 2]),
    ).toEqual([true, false, true, false, false, false]);
  });
});

// A 2D model offers the directions in its plane (KOF-626): a plate on its
// top face holds Ux and Uy, and a Uz ticked before is not held unseen.
describe("the boxes of a form on a 2D model", () => {
  test("a direction out of the plane is unticked", () => {
    expect(onlyShown([true, true, true, false, false, false], [0, 1])).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});
