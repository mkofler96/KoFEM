// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-665: a body's element type set after meshing makes the mesh out of
// date, and the re-mesh that a removed interface refuses names the
// interface as the user named it and says the way out.

import { expect, test } from "bun:test";
import {
  meshStaleMessage,
  type Element,
  type Property,
} from "../../src/store/geometrySlice";
import { interfaceSplitRefusal } from "../../src/lib/interfaceSplit";
import type { BodyInterface } from "../../src/lib/interfaces";

const tet = (id: number, propertyId: number): Element => ({
  id,
  type: "CTETRA",
  nodeIds: [1, 2, 3, 4],
  propertyId,
});
const facet = (id: number, propertyId: number): Element => ({
  id,
  type: "CTRIA3",
  nodeIds: [1, 2, 3],
  propertyId,
});

const stale = (properties: Property[], elements: Element[]) =>
  meshStaleMessage({
    nodes: [{}],
    elements,
    properties,
    meshSuppressedIds: [],
    interfaces: null,
    meshRemovedInterfaceIds: [],
  });

test("a body set to Shell after meshing makes the volume mesh out of date", () => {
  expect(
    stale(
      [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1, discretization: "shell" },
      ],
      [tet(1, 1), tet(2, 2)],
    ),
  ).toBe("Re-mesh: the element type of Body 2 changed after meshing");
});

test("a body set back to Solid after its shell mesh makes it out of date", () => {
  expect(
    stale(
      [
        { id: 1, materialId: 1, discretization: "solid" },
        { id: 3, materialId: 1, thickness: 2, sourceBodyId: 1 },
      ],
      [facet(1, 3)],
    ),
  ).toBe("Re-mesh: the element type of Body 1 changed after meshing");
});

test("a mesh of every body as its element type says is up to date", () => {
  expect(
    stale(
      [
        { id: 1, materialId: 1, discretization: "shell" },
        { id: 2, materialId: 1 },
        { id: 3, materialId: 1, thickness: 2, sourceBodyId: 1 },
      ],
      [facet(1, 3), tet(2, 1), tet(3, 2)],
    ),
  ).toBeNull();
});

test("the removed interface's refusal uses its name and says the way out", () => {
  const interfaces: BodyInterface[] = [
    {
      id: 1,
      bodyA: 1,
      bodyB: 2,
      faceIds: [7],
      type: "bonded",
      removed: true,
      name: "Weld seam",
    },
  ];
  expect(
    interfaceSplitRefusal(interfaces, [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 1, discretization: "shell" },
    ]),
  ).toBe(
    "The interface Weld seam is removed, and only solids can be parted there. Set Body 2 to Solid.",
  );
});
