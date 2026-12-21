// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Creating, moving and deleting a coupling whose reference point lies on a
// beam's axis (KOF-658), through the store and the Rust module's beam
// mesher: the beam's elements pass through the coupling's node while the
// point is on the axis, and a plain beam node takes its place when it leaves.

import { beforeAll, beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import { loadFem } from "../support/wasm.mjs";

const { useModelStore } = await import("../../src/store/modelStore");

const beam = {
  startFace: 4,
  endFace: 9,
  start: [0, 5, 5],
  end: [30, 5, 5],
  direction: [1, 0, 0],
  length: 30,
  sectionSize: 6,
  sectionVertices: [],
  sectionTriangles: [],
};

// A tet whose face 0-1-2 is the coupled surface, below the beam; the beam
// meshed at 10 mm, nodes 4..7 at x = 0, 10, 20, 30.
function model() {
  return {
    nodes: [
      { id: 0, x: 10, y: 0, z: 0 },
      { id: 1, x: 20, y: 0, z: 0 },
      { id: 2, x: 15, y: 10, z: 0 },
      { id: 3, x: 15, y: 5, z: -5 },
      ...[0, 10, 20, 30].map((x, k) => ({ id: 4 + k, x, y: 5, z: 5 })),
    ],
    elements: [
      { id: 0, type: "CTETRA", nodeIds: [0, 1, 2, 3], propertyId: 1 },
      { id: 1, type: "CBEAM", nodeIds: [4, 5], propertyId: 2 },
      { id: 2, type: "CBEAM", nodeIds: [5, 6], propertyId: 2 },
      { id: 3, type: "CBEAM", nodeIds: [6, 7], propertyId: 2 },
    ],
    properties: [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 1, discretization: "beam", beamBody: beam },
    ],
  };
}

const face = {
  label: "Face 1",
  nodeIds: [0, 1, 2],
  geometry: "face",
  cadFaceId: 1,
};

// The beam's nodes from its start to its end: x coordinates and ids.
function chain() {
  const { nodes, elements } = useModelStore.getState();
  const at = new Map(nodes.map((node) => [node.id, node]));
  const next = new Map(
    elements
      .filter((element) => element.type === "CBEAM")
      .map((element) => [element.nodeIds[0], element.nodeIds[1]]),
  );
  const ids = [4];
  for (let id = next.get(4); id !== undefined; id = next.get(id)) ids.push(id);
  return { x: ids.map((id) => at.get(id).x), ids };
}

beforeAll(async () => {
  await loadFem();
});

beforeEach(() => {
  useModelStore.setState({ ...model(), couplingGroups: [] });
});

test("a coupling placed on the beam's axis is a node of the beam", () => {
  useModelStore
    .getState()
    .createCouplingGroup([face], [15, 5, 5], "distributing", [0, 1, 2]);
  const [coupling] = useModelStore.getState().couplingGroups;
  const { x, ids } = chain();
  expect(x).toEqual([0, 7.5, 15, 22.5, 30]);
  expect(ids[2]).toBe(coupling.refNodeId);
});

test("moving it along the beam moves the node; moving it off hands the place to a plain node", () => {
  const store = useModelStore.getState();
  store.createCouplingGroup([face], [15, 5, 5], "distributing", [0, 1, 2]);
  const { id, refNodeId } = useModelStore.getState().couplingGroups[0];
  store.updateCouplingGroup(id, "distributing", [0, 1, 2], [25, 5, 5]);
  // The node it left is a plain beam node, so the whole run from the start
  // to the end is meshed again around the new point.
  const moved = chain();
  expect(moved.x).toEqual([0, 6.25, 12.5, 18.75, 25, 30]);
  expect(moved.ids[4]).toBe(refNodeId);
  expect(moved.ids.filter((nodeId) => nodeId === refNodeId)).toHaveLength(1);

  store.updateCouplingGroup(id, "distributing", [0, 1, 2], [15, 5, 9]);
  const off = chain();
  expect(off.x).toEqual([0, 6.25, 12.5, 18.75, 25, 30]);
  expect(off.ids).not.toContain(refNodeId);
  const point = useModelStore
    .getState()
    .nodes.find((node) => node.id === refNodeId);
  expect([point.x, point.y, point.z]).toEqual([15, 5, 9]);
});

test("deleting it leaves the beam whole and takes only its own node", () => {
  const store = useModelStore.getState();
  store.createCouplingGroup([face], [15, 5, 5], "kinematic", [0, 1, 2]);
  const { id, refNodeId } = useModelStore.getState().couplingGroups[0];
  store.deleteCouplingGroup(id);
  const { x, ids } = chain();
  expect(x).toEqual([0, 7.5, 15, 22.5, 30]);
  expect(ids).not.toContain(refNodeId);
  const { nodes, elements } = useModelStore.getState();
  expect(nodes.some((node) => node.id === refNodeId)).toBe(false);
  const used = new Set(elements.flatMap((element) => element.nodeIds));
  expect(nodes.every((node) => used.has(node.id))).toBe(true);
});

test("a second coupling at the same beam point is refused and changes nothing", () => {
  const store = useModelStore.getState();
  store.createCouplingGroup([face], [15, 5, 5], "distributing", [0, 1, 2]);
  const before = useModelStore.getState();
  const first = before.couplingGroups[0].name;
  const second = `Coupling ${before.nextCouplingGroupId}`;
  expect(() =>
    store.createCouplingGroup([face], [15, 5, 5], "kinematic", [0, 1, 2]),
  ).toThrow(`"${first}" and "${second}"`);
  const after = useModelStore.getState();
  expect(after.couplingGroups).toEqual(before.couplingGroups);
  expect(after.nodes).toEqual(before.nodes);
  expect(after.elements).toEqual(before.elements);
});
