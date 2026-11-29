// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import {
  startPanel,
  titleCase,
} from "../../../examples/validation/lib/start-panel.mjs";

// The app's start panel lists the examples from the catalog (KOF-529):
// showcases, the validation cases, and the NAFEMS benchmarks on their own.

const showcase = (id, name) => ({ id, name, kind: "showcase" });
const kase = (id, name, group, namePrefix = "") => ({
  id,
  name,
  kind: "case",
  group: { id: group, name: group, namePrefix },
});

const ENTRIES = [
  kase("axial-bar", "Axial bar in tension", "analytical"),
  kase("nafems-le1", "NAFEMS LE1: elliptic membrane", "nafems", "NAFEMS "),
  showcase("mbb-beam-topopt", "MBB beam, topology optimization"),
  kase("tie-cantilever", "Tied cantilever beam", "ties"),
  showcase("angle-bracket", "Angle bracket, meshing the fillet"),
];

describe("startPanel", () => {
  test("sorts the examples into showcases, validation and NAFEMS, in catalog order", () => {
    expect(startPanel(ENTRIES, new Set())).toEqual({
      sections: [
        {
          id: "showcases",
          examples: [
            { id: "mbb-beam-topopt", name: "MBB Beam, Topology Optimization" },
            {
              id: "angle-bracket",
              name: "Angle Bracket, Meshing the Fillet",
            },
          ],
        },
        {
          id: "validation",
          examples: [
            { id: "axial-bar", name: "Axial Bar in Tension" },
            { id: "tie-cantilever", name: "Tied Cantilever Beam" },
          ],
        },
        {
          id: "nafems",
          examples: [{ id: "nafems-le1", name: "LE1: Elliptic Membrane" }],
        },
      ],
    });
  });

  test("leaves out the examples hidden from it", () => {
    const panel = startPanel(ENTRIES, new Set(["angle-bracket", "axial-bar"]));
    expect(panel.sections.flatMap((s) => s.examples.map((e) => e.id))).toEqual([
      "mbb-beam-topopt",
      "tie-cantilever",
      "nafems-le1",
    ]);
  });

  test("refuses a hidden id that is not an example", () => {
    expect(() => startPanel(ENTRIES, new Set(["no-such-example"]))).toThrow(
      'hidden from the start panel: "no-such-example" is not an example',
    );
  });
});

describe("titleCase", () => {
  test.each([
    ["Plate with a hole", "Plate with a Hole"],
    ["Bar under end pressure", "Bar under End Pressure"],
    ["Tied thick-walled cylinder", "Tied Thick-Walled Cylinder"],
    ["Plate with a hole (shells)", "Plate with a Hole (Shells)"],
    [
      "LE11: solid cylinder/taper/sphere, temperature loading",
      "LE11: Solid Cylinder/Taper/Sphere, Temperature Loading",
    ],
    [
      "Cook's membrane, nearly incompressible",
      "Cook's Membrane, Nearly Incompressible",
    ],
    ["LE3: hemisphere with point loads", "LE3: Hemisphere with Point Loads"],
    ["Scordelis–Lo roof", "Scordelis–Lo Roof"],
    ["A plate to load", "A Plate to Load"],
  ])("%s → %s", (name, title) => {
    expect(titleCase(name)).toBe(title);
  });
});
