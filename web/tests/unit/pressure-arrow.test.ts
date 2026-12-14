// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A pressure's arrow points the way the solve pushes (KOF-626): −p·n̂, with n̂
// the loaded face's outward normal, away from the element the face belongs
// to; on a shell facet against its winding normal. A positive pressure
// pushes in, a negative one (a tension) pulls out. The model's centre has
// nothing to do with it.

import { describe, expect, test } from "bun:test";
import { nodalLoadVectors, pressureArrow } from "../../src/lib/nodalLoadGlyphs";
import type { NamedLoadGroup } from "../../src/store/boundaryGroups";
import type { Element, Node } from "../../src/store/geometrySlice";

function pressure(value: number, nodeIds: number[]): NamedLoadGroup {
  return {
    id: 1,
    name: "Pressure",
    kind: "pressure",
    dof: 0,
    totalForce: value,
    faces: [{ id: 1, label: "Face 1", nodeIds, geometry: "face" }],
  };
}

function arrow(
  group: NamedLoadGroup,
  nodes: Node[],
  elements: Element[],
): { pos: number[]; dir: number[] } {
  const found = pressureArrow(group, {
    loadGroups: [group],
    nodes,
    elements,
    couplingGroups: [],
  });
  if (found === null) throw new Error("no arrow");
  return { pos: [...found.pos], dir: found.dir.map((v) => v + 0) };
}

// A bar of three unit hexahedra along x, 0 ≤ x ≤ 3. Its centre (1.5, 0.5,
// 0.5) lies far along the bar from the end cell's top face.
const barNodes: Node[] = [];
for (let i = 0; i <= 3; i++)
  for (let j = 0; j <= 1; j++)
    for (let k = 0; k <= 1; k++)
      barNodes.push({ id: 1 + i * 4 + j * 2 + k, x: i, y: j, z: k });
const at = (i: number, j: number, k: number) => 1 + i * 4 + j * 2 + k;
const bar: Element[] = [0, 1, 2].map((i) => ({
  id: i + 1,
  type: "CHEXA",
  propertyId: 1,
  nodeIds: [
    at(i, 0, 0),
    at(i + 1, 0, 0),
    at(i + 1, 1, 0),
    at(i, 1, 0),
    at(i, 0, 1),
    at(i + 1, 0, 1),
    at(i + 1, 1, 1),
    at(i, 1, 1),
  ],
}));
// The top face (z = 1) of the end cell, 2 ≤ x ≤ 3.
const endTop = [at(2, 0, 1), at(3, 0, 1), at(3, 1, 1), at(2, 1, 1)];

describe("a pressure on a solid face", () => {
  test("a positive pressure points into the body, along the face normal", () => {
    const { pos, dir } = arrow(pressure(5, endTop), barNodes, bar);
    expect(dir).toEqual([0, 0, -1]);
    expect(pos).toEqual([2.5, 0.5, 1]);
  });

  test("a negative pressure points out of it", () => {
    expect(arrow(pressure(-5, endTop), barNodes, bar).dir).toEqual([0, 0, 1]);
  });

  test("each node's glyph pushes along the face normal too", () => {
    const byNode = nodalLoadVectors({
      loadGroups: [pressure(-5, endTop)],
      nodes: barNodes,
      elements: bar,
      couplingGroups: [],
    });
    expect(byNode.size).toBe(4);
    for (const { dir } of byNode.values())
      expect(dir.map((v) => v + 0)).toEqual([0, 0, 1]);
  });
});

// The issue's 2D case: a tension on an edge of a plane-stress section pulls
// the edge outward. Two CPLANE3 triangles over the unit square in z = 5.
describe("a pressure on an edge of a 2D section", () => {
  const nodes: Node[] = [
    { id: 1, x: 0, y: 0, z: 5 },
    { id: 2, x: 1, y: 0, z: 5 },
    { id: 3, x: 1, y: 1, z: 5 },
    { id: 4, x: 0, y: 1, z: 5 },
  ];
  const elements: Element[] = [
    { id: 1, type: "CPLANE3", nodeIds: [1, 2, 3], propertyId: 1 },
    { id: 2, type: "CPLANE3", nodeIds: [1, 3, 4], propertyId: 1 },
  ];

  test("a tension (−100 MPa) on the x = 1 edge points outward, +x", () => {
    const { pos, dir } = arrow(pressure(-100, [2, 3]), nodes, elements);
    expect(dir).toEqual([1, 0, 0]);
    expect(pos).toEqual([1, 0.5, 5]);
  });

  test("a positive pressure on it points inward, −x", () => {
    expect(arrow(pressure(100, [2, 3]), nodes, elements).dir).toEqual([
      -1, 0, 0,
    ]);
  });
});

// A shell has no inside: a positive pressure pushes against the facet's
// winding normal, as the shell solve applies it.
describe("a pressure on shell facets", () => {
  const nodes: Node[] = [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 1, y: 0, z: 0 },
    { id: 3, x: 0, y: 1, z: 0 },
  ];
  const elements: Element[] = [
    { id: 1, type: "CTRIA3", nodeIds: [1, 2, 3], propertyId: 1 },
  ];

  test("points against the winding normal for a positive pressure", () => {
    expect(arrow(pressure(2, [1, 2, 3]), nodes, elements).dir).toEqual([
      0, 0, -1,
    ]);
  });
});

// A pressure on a beam's end face acts over the section along the beam's
// outward axis (lib/solveLoads), so its arrow sits on the end node and
// pushes back along the beam (Codex review on PR #795).
describe("a pressure on a beam end face", () => {
  const nodes: Node[] = [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 0, y: 5, z: 0 },
    { id: 3, x: 0, y: 10, z: 0 },
  ];
  const elements: Element[] = [
    { id: 1, type: "CBEAM", nodeIds: [1, 2], propertyId: 1 },
    { id: 2, type: "CBEAM", nodeIds: [2, 3], propertyId: 1 },
  ];

  test("a positive pressure on the y = 10 end pushes along −y", () => {
    const { pos, dir } = arrow(pressure(3, [3]), nodes, elements);
    expect(dir).toEqual([0, -1, 0]);
    expect(pos).toEqual([0, 10, 0]);
  });

  test("a tension on it pulls along +y", () => {
    expect(arrow(pressure(-3, [3]), nodes, elements).dir).toEqual([0, 1, 0]);
  });
});
