// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plotted stress fields, recovered at the nodes by the Rust module
// (KOF-506, KOF-532): each element weighs by its volume (the corner
// tetrahedron of a 4- or 10-node tetrahedron, six tetrahedra for a
// hexahedron, area times thickness for a shell facet), as the safety factor
// and the percentiles weigh them. Von Mises is taken of the recovered stress
// tensors (KOF-555); a result saved before it carried tensors recovers its
// element von Mises values instead. The colours, the legend, the probes and
// the hand check read this one field.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import {
  computeResultRange,
  nodalResultValues,
} from "../../src/lib/resultField.ts";
import { readProbes } from "../../src/lib/resultProbe.ts";
import { safetyFactors } from "../../src/lib/safetyFactor.ts";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";
import plateWithHole from "../../../examples/validation/cases/plate-with-hole.mjs";

beforeAll(async () => {
  await loadFem();
});

const node = (id, x, y, z) => ({ id, x, y, z });
const zero = (count) => new Float64Array(3 * count);
const plotted = (result, field, nodes, elements, properties, surface) =>
  Array.from(
    nodalResultValues(result, field, nodes, elements, properties, surface),
  );

// Two tetrahedra on either side of the face 1-2-3, the second twice as tall:
// volumes 1/6 and 2/6.
const tetNodes = [
  node(1, 0, 0, 0),
  node(2, 1, 0, 0),
  node(3, 0, 1, 0),
  node(4, 0, 0, 1),
  node(5, 0, 0, -2),
];
const midpoint = (id, a, b) =>
  node(
    id,
    (tetNodes[a - 1].x + tetNodes[b - 1].x) / 2,
    (tetNodes[a - 1].y + tetNodes[b - 1].y) / 2,
    (tetNodes[a - 1].z + tetNodes[b - 1].z) / 2,
  );
// The same two as 10-node tetrahedra, the mid-side nodes in the order
// 12 23 31 14 24 34; the face 1-2-3 and its mid-side nodes 6, 7, 8 are shared.
const quadraticNodes = [
  ...tetNodes,
  midpoint(6, 1, 2),
  midpoint(7, 2, 3),
  midpoint(8, 3, 1),
  midpoint(9, 1, 4),
  midpoint(10, 2, 4),
  midpoint(11, 3, 4),
  midpoint(12, 1, 5),
  midpoint(13, 2, 5),
  midpoint(14, 3, 5),
];
const quadraticTets = [
  {
    id: 1,
    type: "CTETRA",
    nodeIds: [1, 2, 3, 4, 6, 7, 8, 9, 10, 11],
    propertyId: 1,
  },
  {
    id: 2,
    type: "CTETRA",
    nodeIds: [1, 3, 2, 5, 8, 7, 6, 12, 14, 13],
    propertyId: 1,
  },
];

// A unit cube on z ∈ [0, 1] and a 1×1×3 box below it, sharing the face z = 0
// (nodes 1–4).
const hexNodes = [0, 1, -3].flatMap((z, layer) =>
  [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([x, y], k) => node(4 * layer + k + 1, x, y, z)),
);
const hexes = [
  { id: 1, type: "CHEXA", nodeIds: [1, 2, 3, 4, 5, 6, 7, 8], propertyId: 1 },
  { id: 2, type: "CHEXA", nodeIds: [9, 10, 11, 12, 1, 2, 3, 4], propertyId: 1 },
];

// These results carry von Mises values but no stress tensors, as a file saved
// before KOF-447 does.
describe("element volume weights", () => {
  test("10-node tetrahedra weigh by their corner tetrahedron", () => {
    const values = plotted(
      { displacements: zero(14), vonMises: Float64Array.from([100, 40]) },
      "Von Mises stress",
      quadraticNodes,
      quadraticTets,
      [],
      "top",
    );
    const shared = (100 + 2 * 40) / 3;
    for (const id of [1, 2, 3, 6, 7, 8])
      expect(values[id - 1]).toBeCloseTo(shared, 12);
    for (const id of [4, 9, 10, 11])
      expect(values[id - 1]).toBeCloseTo(100, 12);
    for (const id of [5, 12, 13, 14])
      expect(values[id - 1]).toBeCloseTo(40, 12);
  });

  test("hexahedra weigh by volume", () => {
    const values = plotted(
      { displacements: zero(12), vonMises: Float64Array.from([100, 40]) },
      "Von Mises stress",
      hexNodes,
      hexes,
      [],
      "top",
    );
    for (const id of [1, 2, 3, 4])
      expect(values[id - 1]).toBeCloseTo((100 + 3 * 40) / 4, 12);
  });

  test("a stress component at the element corners weighs by element volume too", () => {
    // σxx 100 at every corner of the cube, 40 at every corner of the box.
    const tensors = Float64Array.from(
      [100, 40].flatMap((sxx) =>
        Array.from({ length: 8 }, () => [sxx, 0, 0, 0, 0, 0]).flat(),
      ),
    );
    const values = plotted(
      {
        displacements: zero(12),
        stress: { top: tensors, middle: tensors, bottom: tensors },
      },
      "Normal stress σxx",
      hexNodes,
      hexes,
      [],
      "middle",
    );
    expect(values[0]).toBeCloseTo((100 + 3 * 40) / 4, 12);
  });

  test("a shell facet weighs by its area times the thickness it was solved with", () => {
    // Two unit right triangles sharing the edge 2-3; the second body is
    // three times thicker in the solve. The model's properties have changed
    // since, and the solve's are the ones the stresses belong to.
    const nodes = [
      node(1, 0, 0, 0),
      node(2, 1, 0, 0),
      node(3, 0, 1, 0),
      node(4, 1, 1, 0),
    ];
    const elements = [
      { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 },
      { id: 2, type: "CTRIA3", nodeIds: [2, 4, 3], propertyId: 2 },
    ];
    const property = (id, thickness) => ({
      id,
      name: `P${id}`,
      materialId: 1,
      thickness,
    });
    const run = {
      path: "shell",
      preconditioner: "amg",
      elementOrder: 1,
      largeDeformation: null,
      warnings: [],
      materials: [],
      properties: [property(1, 1), property(2, 3)],
    };
    const values = plotted(
      {
        displacements: zero(4),
        vonMises: Float64Array.from([100, 20]),
        run,
      },
      "Von Mises stress",
      nodes,
      elements,
      [property(1, 5), property(2, 5)],
      "top",
    );
    expect(values[1]).toBeCloseTo((100 + 3 * 20) / 4, 12);
  });

  test("an element without volume has no weight and is refused", () => {
    // The second tetrahedron's apex lies in the shared face.
    const flat = tetNodes.map((n) => (n.id === 5 ? node(5, 0.2, 0.2, 0) : n));
    const tets = [
      { id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 },
      { id: 2, type: "CTETRA", nodeIds: [1, 3, 2, 5], propertyId: 1 },
    ];
    expect(() =>
      nodalResultValues(
        { displacements: zero(5), vonMises: Float64Array.from([100, 40]) },
        "Von Mises stress",
        flat,
        tets,
        [],
        "top",
      ),
    ).toThrow(/element 1 .* no weight/);
  });
});

describe("a quadratic-tetrahedron example", () => {
  test("the plotted max of von Mises is the safety factor's max @pipeline", async () => {
    const build = await buildFromRecipe(
      "plate-with-hole",
      plateWithHole.recipe,
    );
    // Quadratic elements; the mesh stores their corners, and the solver adds
    // the mid-side nodes.
    expect(build.meshSettings.order).toBe(2);
    const materials = build.materials.map((m) => ({
      ...m,
      yieldStrength: 250,
    }));
    const range = computeResultRange(
      build.result,
      "Von Mises stress",
      build.nodes,
      build.elements,
      build.properties,
      "top",
    );
    const [row] = safetyFactors(
      build.result,
      build.nodes,
      build.elements,
      build.properties,
      materials,
    );
    console.log(
      `plate-with-hole: plotted max ${range.max} MPa, safety factor max ${row.maxVonMises} MPa`,
    );
    expect(range.max).toBeCloseTo(row.maxVonMises, 9);
    expect(range.min).toBeGreaterThanOrEqual(0);
  });
});

describe("stress fields averaged to the nodes", () => {
  const nodes = [
    node(1, 0, 0, 0),
    node(2, 1, 0, 0),
    node(3, 0, 1, 0),
    node(4, 1, 1, 0),
  ];
  // Two shell facets of equal area and thickness sharing the edge 2–3.
  const elements = [
    { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 },
    { id: 2, type: "CTRIA3", nodeIds: [2, 4, 3], propertyId: 1 },
  ];
  const properties = [{ id: 1, name: "P1", materialId: 1, thickness: 2 }];
  const uniform = (...facets) =>
    Float64Array.from(facets.flatMap((t) => [...t, ...t, ...t]));
  const result = {
    displacements: zero(4),
    vonMises: Float64Array.from([1, 2]),
    stress: {
      top: uniform([11, 0, -1, 0, 0, 0], [31, 0, -2, 0, 0, 0]),
      middle: uniform([5, 0, 0, 0, 0, 0], [15, 0, 0, 0, 0, 0]),
      bottom: uniform([0, -1, 0, -2, 0, 0], [0, -3, 0, -4, 0, 0]),
    },
  };
  const field = (field, surface, from = result) =>
    plotted(from, field, nodes, elements, properties, surface);
  const expectClose = (actual, expected) =>
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 12));

  test("a component on the chosen surface", () => {
    // Node 1 is on facet 1 only, node 4 on facet 2 only, nodes 2 and 3 on both.
    expectClose(field("Normal stress σxx", "top"), [11, 21, 21, 31]);
    expectClose(field("Normal stress σxx", "middle"), [5, 10, 10, 15]);
    expectClose(field("Shear stress τxy", "bottom"), [-2, -3, -3, -4]);
  });

  test("each element's principal stresses", () => {
    expectClose(field("Max principal stress σ1", "top"), [11, 21, 21, 31]);
    const range = computeResultRange(
      result,
      "Min principal stress σ3",
      nodes,
      elements,
      properties,
      "bottom",
    );
    // Facet 1 bottom: [[0, −2], [−2, −1]] in x, y; facet 2: [[0, −4], [−4, −3]].
    expect(range.min).toBeCloseTo((-3 - Math.sqrt(73)) / 2, 12);
    expect(range.max).toBeCloseTo((-1 - Math.sqrt(17)) / 2, 12);
  });

  test("each node over the element corners at it", () => {
    // Facet 1's corners at nodes 1, 2, 3 read 1; facet 2's at 2, 4, 3 read 4
    // (σxx only): two samples, too few for a fit (KOF-532).
    const tensors = Float64Array.from(
      [1, 1, 1, 4, 4, 4].flatMap((v) => [v, 0, 0, 0, 0, 0]),
    );
    const cornered = {
      displacements: zero(4),
      stress: { top: tensors, middle: tensors, bottom: tensors },
    };
    expectClose(field("Normal stress σxx", "middle", cornered), [
      1,
      (1 + 4) / 2,
      (1 + 4) / 2,
      4,
    ]);
  });

  test("von Mises is the worse surface's, whichever surface is chosen", () => {
    // Taken of the tensors recovered at each node (two facets are too few
    // for a fit, so the nodes they share take their mean), not of the
    // result's per-facet von Mises values.
    const vonMises = ([xx, yy, zz, xy, yz, zx]) =>
      Math.sqrt(
        0.5 * ((xx - yy) ** 2 + (yy - zz) ** 2 + (zz - xx) ** 2) +
          3 * (xy ** 2 + yz ** 2 + zx ** 2),
      );
    const top = [
      [11, 0, -1, 0, 0, 0],
      [21, 0, -1.5, 0, 0, 0],
      [21, 0, -1.5, 0, 0, 0],
      [31, 0, -2, 0, 0, 0],
    ];
    const bottom = [
      [0, -1, 0, -2, 0, 0],
      [0, -2, 0, -3, 0, 0],
      [0, -2, 0, -3, 0, 0],
      [0, -3, 0, -4, 0, 0],
    ];
    const expected = top.map((t, i) =>
      Math.max(vonMises(t), vonMises(bottom[i])),
    );
    for (const surface of ["top", "middle", "bottom"])
      expectClose(field("Von Mises stress", surface), expected);
  });

  test("a probe reads the component at its point", () => {
    const [reading] = readProbes(
      [{ id: 1, point: [0, 0, 0], triangle: [1, 2, 3] }],
      {
        nodes,
        elements,
        properties,
        result,
        surfaceTriangles: [],
        surfaceFaceIds: [],
      },
      "Normal stress σyy",
      "top",
    );
    expect(reading).toMatchObject({ kind: "value", value: 0 });
  });

  test("a probe reads the node-averaged von Mises stress of a shell", () => {
    // Two facets of equal area on CAD face 1, carrying 100 and 200 MPa:
    // nodes 1 and 3 are shared and average to 150.
    const square = [
      node(1, 0, 0, 0),
      node(2, 10, 0, 0),
      node(3, 10, 10, 0),
      node(4, 0, 10, 0),
    ];
    const facets = [
      { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 },
      { id: 2, type: "CTRIA3", nodeIds: [1, 3, 4], propertyId: 1 },
    ];
    const onFace = (id, point) => ({ id, point, cadFaceId: 1 });
    const [atNode, inside] = readProbes(
      [onFace(1, [10, 0, 0]), onFace(2, [20 / 3, 10 / 3, 0])],
      {
        nodes: square,
        elements: facets,
        properties,
        surfaceTriangles: [
          [1, 2, 3],
          [1, 3, 4],
        ],
        surfaceFaceIds: [1, 1],
        result: {
          displacements: zero(4),
          vonMises: Float64Array.from([100, 200]),
        },
      },
      "Von Mises stress",
      "top",
    );
    expect(atNode.value).toBeCloseTo(100, 12);
    expect(inside.value).toBeCloseTo((150 + 100 + 150) / 3, 12);
  });
});
