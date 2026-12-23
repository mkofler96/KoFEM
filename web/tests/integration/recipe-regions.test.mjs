// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A recipe's body split and region sizes build what the app builds (KOF-526):
// the pieces of a split body are regions of that body, meshed conforming
// across the cut, and a region with a size of its own is meshed at that size.

import { beforeAll, describe, expect, test } from "bun:test";
import { prismStep } from "../../../examples/gallery/step-prism.mjs";
import { APP_STEEL } from "../../../examples/validation/lib/recipe.mjs";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";

// A 40 × 10 × 10 mm block, cut at x = 20; the left piece meshed at 1 mm, the
// right one at the global 5 mm.
const LENGTH = 40;
const CUT = 20;
const block = {
  step: () =>
    prismStep(
      [
        [0, 0],
        [LENGTH, 0],
        [LENGTH, 10],
        [0, 10],
      ],
      10,
      "Block",
    ),
  splits: [{ mode: "bodies", origin: [CUT, 0, 0], normal: [1, 0, 0] }],
  discretization: { kind: "solid" },
  mesh: {
    maxElementSize: 5,
    order: 1,
    regionSizes: [{ faces: [{ at: [CUT / 2, 5, 10] }], size: 1 }],
  },
  material: APP_STEEL,
  supports: [
    { name: "Clamp", faces: [{ at: [0, 5, 5] }], dofs: [0, 1, 2], value: 0 },
  ],
  loads: [
    {
      name: "Tip",
      kind: "force",
      faces: [{ at: [LENGTH, 5, 5] }],
      components: [0, -100, 0],
    },
  ],
  readout: {
    quantityKey: "tipDeflection",
    probe: {
      kind: "displacement",
      component: 1,
      faces: [{ at: [LENGTH, 5, 5] }],
      unit: "mm",
    },
    formula: "−P·L³ / (3·E·I)",
    reference: -(100 * LENGTH ** 3) / (3 * APP_STEEL.young * (10 ** 4 / 12)),
  },
};

let build;
beforeAll(async () => {
  build = await buildFromRecipe("split-block", block);
});

const regionOf = (pick) => build.properties.find(pick);
const nodesOf = (propertyId) =>
  new Set(
    build.elements
      .filter((e) => e.propertyId === propertyId)
      .flatMap((e) => e.nodeIds),
  );

describe("a body split into two regions", () => {
  test("both pieces are regions of Body 1", () => {
    expect(build.properties.map((p) => p.body)).toEqual([1, 1]);
  });

  test("the region named by its face carries its size; the other has none", () => {
    expect(
      build.properties.map((p) => p.maxElementSize ?? null).sort(),
    ).toEqual(["1", null]);
  });

  test("the mesh is conforming across the cut: the regions share its nodes", () => {
    const fine = regionOf((p) => p.maxElementSize === "1").id;
    const coarse = regionOf((p) => p.maxElementSize === undefined).id;
    const coarseNodes = nodesOf(coarse);
    const shared = [...nodesOf(fine)].filter((n) => coarseNodes.has(n));
    expect(shared.length).toBeGreaterThan(0);
    const xOf = new Map(build.nodes.map((n) => [n.id, n.x]));
    for (const n of shared) expect(xOf.get(n)).toBeCloseTo(CUT, 6);
  });

  // Two equal pieces mesh alike without a region size. The coarse piece grades
  // up from the 1 mm triangles of the shared cut face, so the ratio stays well
  // below (5 / 1)³.
  test("the region with a size of its own is meshed finer", () => {
    const count = (pick) =>
      build.elements.filter((e) => e.propertyId === regionOf(pick).id).length;
    expect(count((p) => p.maxElementSize === "1")).toBeGreaterThan(
      4 * count((p) => p.maxElementSize === undefined),
    );
  });
});
