// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The material row of the Solve and Optimize pre-flight checks, once every
// body resolves to a confirmed material (KOF-415). It counts the bodies of
// the analysis and the materials they use (KOF-628): not the property table's
// entries, which also hold the shell sections a mesh derived, and not the
// materials nobody uses.

import { expect, test } from "bun:test";
import { materialCheckLabel } from "../../src/lib/modelDisplay";

const steel = { id: 1, name: "Steel", young: 210000 };
const aluminium = { id: 2, name: "Aluminium", young: 70000 };

test("one body names its material and stiffness", () => {
  expect(materialCheckLabel([steel], [{ id: 1, materialId: 1 }])).toBe(
    "Material assigned · Steel · E=2.100e+5 MPa",
  );
});

test("several bodies count the bodies and the materials", () => {
  expect(
    materialCheckLabel(
      [steel, aluminium],
      [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 2 },
        { id: 3, materialId: 1 },
      ],
    ),
  ).toBe("Materials assigned · 3 bodies · 2 materials");
});

test("several bodies of one material say so in the singular", () => {
  expect(
    materialCheckLabel(
      [steel],
      [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1 },
      ],
    ),
  ).toBe("Materials assigned · 2 bodies · 1 material");
});

test("a shell section the mesh derived is not a body (KOF-628)", () => {
  expect(
    materialCheckLabel(
      [steel],
      [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1, discretization: "shell" },
        { id: 3, materialId: 1, thickness: 2, sourceBodyId: 2 },
      ],
    ),
  ).toBe("Materials assigned · 2 bodies · 1 material");
});

test("a material no body uses is not counted (KOF-628)", () => {
  expect(
    materialCheckLabel(
      [steel, aluminium],
      [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1 },
      ],
    ),
  ).toBe("Materials assigned · 2 bodies · 1 material");
});

test("one body names the material it uses, not the first one listed (KOF-628)", () => {
  expect(
    materialCheckLabel([steel, aluminium], [{ id: 1, materialId: 2 }]),
  ).toBe("Material assigned · Aluminium · E=7.000e+4 MPa");
});

test("a suppressed body is not counted (KOF-628)", () => {
  expect(
    materialCheckLabel(
      [steel, aluminium],
      [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 2, suppressed: true },
      ],
    ),
  ).toBe("Material assigned · Steel · E=2.100e+5 MPa");
});
