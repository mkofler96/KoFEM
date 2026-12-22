// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-665: a body's element type set after meshing makes the mesh out of
// date, and the re-mesh that a removed interface refuses names the
// interface as the user named it and says the way out.

import { beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import type { Element, Property } from "../../src/store/geometrySlice";
import type { BodyInterface } from "../../src/lib/interfaces";

const { useModelStore } = await import("../../src/store/modelStore");
const { meshStaleMessage, withoutMeshDerivations } =
  await import("../../src/store/geometrySlice");
const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile");
const { interfaceSplitRefusal } = await import("../../src/lib/interfaceSplit");

const tet = (id: number, propertyId: number): Element => ({
  id,
  type: "CTETRA",
  nodeIds: [1, 2, 3, 4],
  propertyId,
});

const state = () => useModelStore.getState();
const stale = () => meshStaleMessage(state());
const meshed = (properties: Property[]) =>
  useModelStore.setState({
    nodes: [1, 2, 3, 4].map((id) => ({ id, x: id, y: id * id, z: 0 })),
    elements: properties.map((p, i) => tet(i + 1, p.id)),
    properties,
    meshSuppressedIds: [],
    interfaces: null,
    meshRemovedInterfaceIds: [],
  });

beforeEach(() =>
  meshed([
    { id: 1, materialId: 1 },
    { id: 2, materialId: 1 },
  ]),
);

test("a body set to Shell after meshing makes the volume mesh out of date", () => {
  state().setBodyDiscretization(2, "shell");
  expect(stale()).toBe(
    "Re-mesh: the element type of Body 2 changed after meshing",
  );
});

test("setting the body back to what it was meshed as makes the mesh current", () => {
  state().setBodyDiscretization(2, "shell");
  state().setBodyDiscretization(2, "beam");
  expect(stale()).not.toBeNull();
  state().setBodyDiscretization(2, "solid");
  expect(stale()).toBeNull();
});

// The solve idealises such a body itself (lib/solve/autoShell), and an
// analysis that holds one may have no geometry left to mesh.
test("tetrahedra of a body that was Shell when they were made are up to date", () => {
  meshed([{ id: 1, materialId: 1, discretization: "shell" }]);
  expect(stale()).toBeNull();
});

test("the mesh is still out of date after save and load", () => {
  state().setBodyDiscretization(2, "shell");
  const opened = parseAnalysisFile(serializeAnalysis(state()));
  expect(opened.properties[1].meshedAs).toBe("solid");
});

test("an element type set before the first mesh changes no mesh", () => {
  useModelStore.setState({ nodes: [], elements: [] });
  state().setBodyDiscretization(2, "shell");
  expect(state().properties[1].meshedAs).toBeUndefined();
});

test("a new mesh takes the element types as they are", () => {
  state().setBodyDiscretization(2, "shell");
  expect(withoutMeshDerivations(state().properties)).toEqual([
    { id: 1, materialId: 1 },
    { id: 2, materialId: 1, discretization: "shell" },
  ]);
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
