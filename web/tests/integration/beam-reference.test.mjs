// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point on a beam's axis is a node of that beam
// (KOF-658), through the Rust module (kofem_fem::beam::axis_node): which
// beam a point lies on, where the panel offers a point on a beam, the store
// ids of the split beam, and the panel's check that two couplings do not
// share one beam point.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

const {
  beamAxisOptions,
  beamOnAxis,
  placeReferenceOnBeam,
  sharedBeamPoint,
  threadBeamNode,
} = await import("../../src/lib/beamReference");
const { referencePointOptions } = await import("../../src/lib/coupling");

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
const properties = [{ id: 1 }, { id: 2, beamBody: beam }];

// A tet (ids 0..3, element 0) and the beam meshed at 10 mm: nodes 4..7 at
// x = 0, 10, 20, 30, elements 1..3.
function mesh() {
  return {
    nodes: [
      { id: 0, x: 0, y: 0, z: 0 },
      { id: 1, x: 1, y: 0, z: 0 },
      { id: 2, x: 0, y: 1, z: 0 },
      { id: 3, x: 0, y: 0, z: 1 },
      ...[0, 10, 20, 30].map((x, k) => ({ id: 4 + k, x, y: 5, z: 5 })),
    ],
    elements: [
      { id: 0, type: "CTETRA", nodeIds: [0, 1, 2, 3], propertyId: 1 },
      { id: 1, type: "CBEAM", nodeIds: [4, 5], propertyId: 2 },
      { id: 2, type: "CBEAM", nodeIds: [5, 6], propertyId: 2 },
      { id: 3, type: "CBEAM", nodeIds: [6, 7], propertyId: 2 },
    ],
  };
}

// The beam's nodes from its start to its end, as x coordinates and ids.
function chain(model) {
  const at = new Map(model.nodes.map((node) => [node.id, node]));
  const next = new Map(
    model.elements
      .filter((element) => element.type === "CBEAM")
      .map((element) => [element.nodeIds[0], element.nodeIds[1]]),
  );
  const ids = [4];
  for (let id = next.get(4); id !== undefined; id = next.get(id)) ids.push(id);
  return { x: ids.map((id) => at.get(id).x), ids };
}

function withPoint(x, id = 100) {
  const model = mesh();
  model.nodes.push({ id, x, y: 5, z: 5 });
  return model;
}

beforeAll(async () => {
  await loadFem();
});

test("a point strictly inside a beam's axis lies on that beam; its ends and points beside it do not", () => {
  expect(beamOnAxis([15, 5, 5], properties)).toBe(2);
  expect(beamOnAxis([15, 5 + 1e-9, 5], properties)).toBe(2);
  expect(beamOnAxis([0, 5, 5], properties)).toBeNull();
  expect(beamOnAxis([30, 5, 5], properties)).toBeNull();
  expect(beamOnAxis([15, 5.1, 5], properties)).toBeNull();
  // A suppressed beam is in no mesh.
  expect(
    beamOnAxis([15, 5, 5], [{ id: 2, beamBody: beam, suppressed: true }]),
  ).toBeNull();
});

test("the panel offers the point of a beam's axis nearest a picked surface it passes", () => {
  // The bottom strip of a bore 3 mm below the beam's axis, 8 mm across.
  expect(beamAxisOptions([12, 5, 2], 8, properties)).toEqual([
    { body: 2, point: [12, 5, 5] },
  ]);
  // A surface farther from the axis than its own size is not the beam's.
  expect(beamAxisOptions([12, 5, -10], 8, properties)).toEqual([]);
  // Nor one whose nearest axis point is the beam's end or beyond it.
  expect(beamAxisOptions([31, 5, 2], 8, properties)).toEqual([]);
});

test("the reference point's choices include the axis point of a beam through the picked surface", () => {
  // A strip 3 mm below the beam's axis, from x = 10 to 14 mm.
  const strip = [
    { id: 0, x: 10, y: 3, z: 2 },
    { id: 1, x: 14, y: 3, z: 2 },
    { id: 2, x: 14, y: 7, z: 2 },
    { id: 3, x: 10, y: 7, z: 2 },
  ];
  const faces = [
    { id: 0, type: "CTRIA3", nodeIds: [0, 1, 2], propertyId: 1 },
    { id: 1, type: "CTRIA3", nodeIds: [0, 2, 3], propertyId: 1 },
  ];
  const options = referencePointOptions(
    [{ nodeIds: [0, 1, 2, 3] }],
    strip,
    faces,
    properties,
  );
  expect(options.map((option) => option.label)).toEqual([
    "Selection centre",
    "Beam axis (body 2)",
  ]);
  expect(options[1].point).toEqual([12, 5, 5]);
  expect(options[1].beam).toBe(2);
  expect(
    referencePointOptions([{ nodeIds: [0, 1, 2, 3] }], strip, faces, []),
  ).toHaveLength(1);
});

test("threading a coupling's node gives the split beam fresh store ids around the coupling's own", () => {
  const threaded = threadBeamNode(withPoint(15), 2, 100, new Set(), 200);
  const { x, ids } = chain(threaded);
  expect(x).toEqual([0, 7.5, 15, 22.5, 30]);
  expect(ids).toEqual([4, 200, 100, 201, 7]);
  // The tet is untouched, the old interior nodes are gone, no id is reused.
  expect(threaded.elements[0]).toEqual(mesh().elements[0]);
  expect(threaded.nodes.some((node) => node.id === 5 || node.id === 6)).toBe(
    false,
  );
  const elementIds = threaded.elements.map((element) => element.id);
  expect(new Set(elementIds).size).toBe(elementIds.length);
  expect(Math.min(...elementIds.slice(1))).toBe(4);
});

test("a coupling's node on an existing beam node takes that node's place", () => {
  const threaded = threadBeamNode(withPoint(10), 2, 100, new Set(), 200);
  expect(chain(threaded)).toEqual({ x: [0, 10, 20, 30], ids: [4, 100, 6, 7] });
  expect(threaded.nodes.some((node) => node.id === 5)).toBe(false);
});

test("another coupling's node bounds the run that is meshed again", () => {
  const first = threadBeamNode(withPoint(10), 2, 100, new Set(), 200);
  first.nodes.push({ id: 101, x: 25, y: 5, z: 5 });
  const threaded = threadBeamNode(first, 2, 101, new Set([100]), 200);
  expect(chain(threaded).x).toEqual([0, 10, 17.5, 25, 30]);
  // The run from x = 0 to the other coupling's node keeps its element.
  const kept = first.elements.find(
    (element) => element.nodeIds[0] === 4 && element.nodeIds[1] === 100,
  );
  expect(threaded.elements).toContainEqual(kept);
});

test("a reference point off every beam stays free", () => {
  const free = withPoint(15);
  free.nodes[free.nodes.length - 1] = { id: 100, x: 15, y: 9, z: 5 };
  expect(
    placeReferenceOnBeam(
      free,
      { refNodeId: 100, point: [15, 9, 5] },
      [{ refNodeId: 100 }],
      properties,
      200,
    ),
  ).toBe(free);
});

test("the panel finds the coupling already at a beam point, and the module refuses to share it", () => {
  const couplings = [{ refNodeId: 100, name: "Coupling 1", point: [10, 5, 5] }];
  expect(sharedBeamPoint([10, 5, 5], null, couplings, properties)).toBe(
    "Coupling 1",
  );
  expect(sharedBeamPoint([10, 5, 5], 100, couplings, properties)).toBeNull();
  expect(sharedBeamPoint([12, 5, 5], null, couplings, properties)).toBeNull();
  expect(sharedBeamPoint([10, 9, 5], null, couplings, properties)).toBeNull();

  const first = threadBeamNode(withPoint(10), 2, 100, new Set(), 200);
  first.nodes.push({ id: 101, x: 10, y: 5, z: 5 });
  expect(() => threadBeamNode(first, 2, 101, new Set([100]), 200)).toThrow(
    /stays where it is/,
  );
});
