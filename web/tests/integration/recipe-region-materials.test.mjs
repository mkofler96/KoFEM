// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A recipe gives a region a material of its own (KOF-544), as Geometry → Body
// → Material does: the region keeps it through meshing, and a temperature
// change expands each region by its own α, so a strip of two bonded layers
// bends.

import { beforeAll, describe, expect, test } from "bun:test";
import { prismStep } from "../../../examples/gallery/step-prism.mjs";
import {
  APP_STEEL,
  validateRecipe,
} from "../../../examples/validation/lib/recipe.mjs";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";

// A 40 × 2 × 4 mm strip, cut at y = 1 into two 1 mm layers; the top layer
// expands ten times as much as the bottom one under ΔT = 100 °C.
const LENGTH = 40;
const CUT = 1;
const low = { ...APP_STEEL, name: "Low α", expansion: 1e-6 };
const high = { ...APP_STEEL, name: "High α", expansion: 1e-5 };
const topLayer = { at: [LENGTH / 2, 2, 2] };
const tip = { at: [LENGTH, 0.5, 2] };

const strip = (overrides = {}) => ({
  step: () =>
    prismStep(
      [
        [0, 0],
        [LENGTH, 0],
        [LENGTH, 2],
        [0, 2],
      ],
      4,
      "Strip",
    ),
  splits: [{ mode: "bodies", origin: [0, CUT, 0], normal: [0, 1, 0] }],
  discretization: { kind: "solid" },
  mesh: { maxElementSize: 1, order: 2 },
  material: low,
  regionMaterials: [{ region: topLayer, material: high }],
  supports: [
    {
      name: "Clamp",
      faces: [{ at: [0, 0.5, 2] }, { at: [0, 1.5, 2] }],
      dofs: [0, 1, 2],
      value: 0,
    },
  ],
  loads: [],
  temperature: { formula: "100" },
  readout: {
    quantityKey: "tipDeflection",
    probe: { kind: "displacement", component: 1, faces: [tip], unit: "mm" },
    formula: "κ·L² / 2",
    reference: -0.1,
  },
  ...overrides,
});

let build;
beforeAll(async () => {
  build = await buildFromRecipe("bimetal-strip", strip());
});

const materialOf = (property) =>
  build.materials.find((m) => m.id === property.materialId);
const meanY = (property) => {
  const ids = new Set(
    build.elements
      .filter((e) => e.propertyId === property.id)
      .flatMap((e) => e.nodeIds),
  );
  const ys = build.nodes.filter((n) => ids.has(n.id)).map((n) => n.y);
  return ys.reduce((a, b) => a + b, 0) / ys.length;
};

describe("a region with a material of its own", () => {
  test("the store holds both materials, each with its α", () => {
    expect(build.materials.map((m) => [m.name, m.expansion]).sort()).toEqual([
      ["High α", 1e-5],
      ["Low α", 1e-6],
    ]);
  });

  test("the region named by its face carries it; the other keeps the recipe's material", () => {
    expect(build.properties.map((p) => p.body)).toEqual([1, 1]);
    const top = build.properties.find((p) => meanY(p) > CUT);
    const bottom = build.properties.find((p) => meanY(p) < CUT);
    expect(materialOf(top).name).toBe("High α");
    expect(materialOf(bottom).name).toBe("Low α");
  });

  // The top layer grows more than the bottom one: the strip curls towards the
  // bottom, so the free end moves in −y.
  test("the temperature change bends the strip towards the layer of lower α", () => {
    expect(build.fe).toBeLessThan(0);
  });
});

describe("validating region materials", () => {
  test("a region material without α is refused under a temperature change", () => {
    const { expansion: _none, ...noAlpha } = high;
    expect(() =>
      validateRecipe(
        "bimetal",
        strip({ regionMaterials: [{ region: topLayer, material: noAlpha }] }),
      ),
    ).toThrow(/regionMaterials\[0\].*expansion/);
  });

  test("a region named twice is refused", async () => {
    await expect(
      buildFromRecipe(
        "bimetal-twice",
        strip({
          regionMaterials: [
            { region: topLayer, material: high },
            {
              region: { at: [LENGTH / 4, 2, 2] },
              material: { ...high, name: "Higher α", expansion: 2e-5 },
            },
          ],
        }),
      ),
    ).rejects.toThrow(/already has a material/);
  });
});
