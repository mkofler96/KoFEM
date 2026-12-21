// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's "Selection centre" is the area centroid of the picked faces
// (KOF-627): on a 10 × 10 face it is the face's centre, however the mesh
// grades its nodes, not the mean of the nodes (2.875 along x here).

import { describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import { referencePointOptions, roundedPoint } from "../../src/lib/coupling";

// A hexahedron as six tetrahedra around its 0–7 diagonal (corner index
// i + 2j + 4k).
const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];

// The box [0, 10] × [0, 10] × [0, 1], graded along x.
function gradedBox() {
  const xs = [0, 0.5, 1, 10];
  const ys = [0, 10];
  const zs = [0, 1];
  const nodes: { id: number; x: number; y: number; z: number }[] = [];
  const id = (i: number, j: number, k: number) =>
    i + xs.length * (j + ys.length * k);
  for (const [k, z] of zs.entries())
    for (const [j, y] of ys.entries())
      for (const [i, x] of xs.entries())
        nodes.push({ id: id(i, j, k), x, y, z });
  const elements: { type: string; nodeIds: number[] }[] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const corner = [0, 1, 2, 3, 4, 5, 6, 7].map((c) =>
      id(i + (c & 1), (c >> 1) & 1, (c >> 2) & 1),
    );
    for (const tet of KUHN)
      elements.push({ type: "CTETRA", nodeIds: tet.map((c) => corner[c]) });
  }
  const top = nodes.filter((node) => node.z === 1).map((node) => node.id);
  return { nodes, elements, top };
}

describe("the selection centre", () => {
  test("is the area centroid of the picked face, not the mean of its nodes", () => {
    const { nodes, elements, top } = gradedBox();
    const [centre] = referencePointOptions(
      [{ nodeIds: top }],
      nodes,
      elements,
      [],
    );
    expect(centre.point[0]).toBeCloseTo(5, 12);
    expect(centre.point[1]).toBeCloseTo(5, 12);
    expect(centre.point[2]).toBeCloseTo(1, 12);
  });

  test("of picked points is their mean", () => {
    const { nodes, elements } = gradedBox();
    const [centre] = referencePointOptions(
      [{ nodeIds: [0] }, { nodeIds: [3] }],
      nodes,
      elements,
      [],
    );
    expect(centre.point).toEqual([5, 0, 0]);
  });
});

// Rounded for display to a millionth of the picked surface's size, not of
// the coordinates' magnitude: a part far from the origin keeps its centre
// where it is (Codex review on PR #796).
describe("the rounded selection centre", () => {
  test("of a part far from the origin stays on the part", () => {
    const { nodes, elements, top } = gradedBox();
    const far = nodes.map((node) => ({ ...node, x: node.x + 1e9 }));
    const [centre] = referencePointOptions(
      [{ nodeIds: top }],
      far,
      elements,
      [],
    );
    expect(roundedPoint(centre.point, centre.size)).toEqual([1000000005, 5, 1]);
  });

  test("drops the centroid's round-off", () => {
    expect(
      roundedPoint([4.999999999999999, 2.0000000000000004, 1], 14),
    ).toEqual([5, 2, 1]);
  });
});
