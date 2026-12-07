// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A recipe can give each body its own element type, as Geometry → Body →
// Element type does (KOF-396): here a strip in two bodies, the clamped one
// Solid, the free one Shell. The build meshes the Shell body to its
// mid-surface, keeps the Solid one as tetrahedra, and solves the two together
// on the app's coupled path, as the worker does for a mixed model.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  extrudedProfilesStep,
  line,
} from "../../../examples/gallery/step-prism.mjs";
import {
  APP_STEEL,
  validateRecipe,
} from "../../../examples/validation/lib/recipe.mjs";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import { routeSolve } from "../../src/lib/solve/route.ts";

// A 200 × 10 mm strip, 20 mm wide, in two bodies that meet at x = 100.
const span = 200,
  thickness = 10,
  width = 20,
  load = 1;
const block = (x0, x1) => ({
  outer: [
    line([x1, 0]),
    line([x1, thickness]),
    line([x0, thickness]),
    line([x0, 0]),
  ],
  holes: [],
});
const solidFace = { at: [span / 4, thickness, width / 2] };
const shellFace = { at: [(3 * span) / 4, thickness, width / 2] };
const tip = [span, thickness / 2, 0];
const strip = {
  step: () =>
    extrudedProfilesStep(
      [block(0, span / 2), block(span / 2, span)],
      width,
      "Strip",
    ),
  splits: [],
  discretization: {
    kind: "mixed",
    bodies: [
      { body: solidFace, kind: "solid" },
      { body: shellFace, kind: "shell", thickness },
    ],
  },
  mesh: { maxElementSize: 2.5, order: 1 },
  material: APP_STEEL,
  supports: [
    {
      name: "Clamp",
      faces: [{ at: [0, thickness / 2, width / 2] }],
      dofs: [0, 1, 2],
      value: 0,
    },
  ],
  loads: [
    {
      name: "Tip",
      kind: "force",
      faces: [{ at: [span, thickness / 2, width / 2] }],
      components: [0, -load, 0],
    },
  ],
  readout: {
    quantityKey: "tipDeflection",
    probe: { kind: "displacement", component: 1, at: tip, unit: "mm" },
    formula: "−P·L³ / (3·E·I)",
    reference:
      -(load * span ** 3) /
      (3 * APP_STEEL.young * ((width * thickness ** 3) / 12)),
  },
};

describe("a recipe with a body per element type", () => {
  test("names every region once, by a point on one of its faces", () => {
    const missing = {
      ...strip,
      discretization: {
        kind: "mixed",
        bodies: [{ body: solidFace, kind: "solid" }],
      },
    };
    expect(() => validateRecipe("strip", strip)).not.toThrow();
    expect(() =>
      validateRecipe("strip", {
        ...strip,
        discretization: {
          kind: "mixed",
          bodies: [{ body: shellFace, kind: "shell" }],
        },
      }),
    ).toThrow(/thickness/);
    expect(() =>
      validateRecipe("strip", {
        ...strip,
        discretization: { kind: "mixed", bodies: [] },
      }),
    ).toThrow(/bodies/);
    // Validated against the geometry when it is built.
    return expect(buildFromRecipe("strip", missing)).rejects.toThrow(
      /region 2 has no element type/,
    );
  });

  describe("built and solved", () => {
    let build;
    beforeAll(async () => {
      build = await buildFromRecipe("strip", strip);
    });

    test("the Solid body is tetrahedra, the Shell body mid-surface facets", () => {
      const types = new Set(build.elements.map((e) => e.type));
      expect([...types].sort()).toEqual(["CTETRA", "CTRIA3"]);
      const shellSections = build.properties.filter(
        (p) => p.sourceBodyId !== undefined,
      );
      expect(shellSections.map((p) => p.sourceBodyId)).toEqual([2]);
      expect(shellSections[0].thickness).toBeCloseTo(thickness, 9);
    });

    test("solves on the app's coupled path", () => {
      expect(routeSolve(build.solvePayload).path).toBe("coupled");
    });

    test("bends the strip by about the beam-theory deflection", () => {
      // Four linear tetrahedra through the thickness lock: too stiff, but
      // never softer than the beam, as a loose joint would make it.
      const ratio = build.fe / strip.readout.reference;
      expect(ratio).toBeGreaterThan(0.8);
      expect(ratio).toBeLessThan(1);
    });
  });
});
