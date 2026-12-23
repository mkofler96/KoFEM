// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results → + Add lists the fields of a solve by kind, so a user finds the
// stresses without reading every row. The values read first lead each kind;
// a stress tensor's own components follow them, folded away in the list.

import { describe, expect, test } from "bun:test";
import {
  groupResultFields,
  resultFieldSymbol,
  resultFieldTex,
} from "../../src/lib/resultField.ts";
import { RESULT_TYPES, type ResultType } from "../../src/store/resultsSlice.ts";

const solid3d = RESULT_TYPES.filter(
  (t) => !t.startsWith("Contact") && !t.startsWith("Out-of-plane"),
) as ResultType[];

describe("groupResultFields", () => {
  test("a 3D solve: displacements, then stresses with their components apart", () => {
    expect(groupResultFields(solid3d)).toEqual([
      {
        group: "displacement",
        fields: ["Displacement (magnitude)", "Ux", "Uy", "Uz"],
        components: [],
      },
      {
        group: "stress",
        fields: [
          "Von Mises stress",
          "Max principal stress σ1",
          "Min principal stress σ3",
        ],
        components: [
          "Normal stress σxx",
          "Normal stress σyy",
          "Normal stress σzz",
          "Shear stress τxy",
          "Shear stress τyz",
          "Shear stress τzx",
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
    expect(groups[2].components).toEqual([]);
  });

  test("plane strain's out-of-plane stress is a stress component", () => {
    const groups = groupResultFields([...solid3d, "Out-of-plane stress σzz"]);
    expect(groups.map((g) => g.group)).toEqual(["displacement", "stress"]);
    expect(groups[1].components.at(-1)).toBe("Out-of-plane stress σzz");
  });

  test("plane stress's out-of-plane strain is a strain", () => {
    const groups = groupResultFields([...solid3d, "Out-of-plane strain εzz"]);
    expect(groups.at(-1)).toEqual({
      group: "strain",
      fields: ["Out-of-plane strain εzz"],
      components: [],
    });
  });
});

// One symbol per quantity, as the Theory Guide's notation writes it: a
// lowercase u for displacement. The legend takes it as plain text, the Add
// list as markup for lib/tex.
describe("a field's symbol", () => {
  test.each([
    ["Displacement (magnitude)", "|u|", "$|u|$"],
    ["Ux", "ux", "$u_x$"],
    ["Uz", "uz", "$u_z$"],
    ["Von Mises stress", "σ_vm", "$σ_{\\u{vm}}$"],
    ["Max principal stress σ1", "σ1", "$σ_1$"],
    ["Normal stress σxx", "σxx", "$σ_{xx}$"],
    ["Shear stress τyz", "τyz", "$τ_{yz}$"],
    ["Out-of-plane strain εzz", "εzz", "$ε_{zz}$"],
    ["Contact pressure", "p_c", "$p_{\\u{c}}$"],
  ] as const)("%s", (field, plain, markup) => {
    expect(resultFieldSymbol(field)).toBe(plain);
    expect(resultFieldTex(field)).toBe(markup);
  });

  test("the contact status is a flag, with no symbol to typeset", () => {
    expect(resultFieldTex("Contact status")).toBeNull();
  });
});
