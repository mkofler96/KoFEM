// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → + Add lists the fields of a solve by kind, so a user finds the
// stresses without reading every card.

import { describe, expect, test } from "bun:test";
import { groupResultFields } from "../../src/lib/resultField.ts";
import { RESULT_TYPES, type ResultType } from "../../src/store/resultsSlice.ts";

const solid3d = RESULT_TYPES.filter(
  (t) => !t.startsWith("Contact") && !t.startsWith("Out-of-plane"),
) as ResultType[];

describe("groupResultFields", () => {
  test("a 3D solve: displacements, then stresses, each led by its overall value", () => {
    expect(groupResultFields(solid3d)).toEqual([
      {
        group: "displacement",
        fields: ["Displacement (magnitude)", "Ux", "Uy", "Uz"],
      },
      {
        group: "stress",
        fields: [
          "Von Mises stress",
          "Normal stress σxx",
          "Normal stress σyy",
          "Normal stress σzz",
          "Shear stress τxy",
          "Shear stress τyz",
          "Shear stress τzx",
          "Max principal stress σ1",
          "Min principal stress σ3",
        ],
      },
    ]);
  });

  test("a solve with contact lists its contact fields as their own group", () => {
    const groups = groupResultFields([
      ...solid3d,
      "Contact pressure",
      "Contact status",
    ]);
    expect(groups.map((g) => g.group)).toEqual([
      "displacement",
      "stress",
      "contact",
    ]);
    expect(groups[2].fields).toEqual(["Contact pressure", "Contact status"]);
  });

  test("plane strain's out-of-plane stress is a stress", () => {
    const groups = groupResultFields([...solid3d, "Out-of-plane stress σzz"]);
    expect(groups.map((g) => g.group)).toEqual(["displacement", "stress"]);
    expect(groups[1].fields.at(-1)).toBe("Out-of-plane stress σzz");
  });

  test("plane stress's out-of-plane strain is a strain", () => {
    const groups = groupResultFields([...solid3d, "Out-of-plane strain εzz"]);
    expect(groups.at(-1)).toEqual({
      group: "strain",
      fields: ["Out-of-plane strain εzz"],
    });
  });
});
