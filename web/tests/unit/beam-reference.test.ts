// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point on a beam's axis is a node of that beam
// (KOF-658): which beam a point lies on, where the panel offers a point on a
// beam, and how the beam's elements are split so that the coupling's node is
// one of theirs — and handed back when the coupling leaves.

import { expect, test } from "bun:test";
import {
  beamAxisOptions,
  beamCoupledBodies,
  beamOnAxis,
  placeReferenceOnBeam,
  releaseBeamNode,
  threadBeamNode,
  type AxisPoints,
} from "../../src/lib/beamReference";
import type { BeamBody } from "../../src/lib/beamBodies";
import { referencePointOptions } from "../../src/lib/coupling";
import type { Element, Node } from "../../src/store/geometrySlice";

type Vec3 = [number, number, number];

const beam: BeamBody = {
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

// The beam mesher's rule (kofem_fem::beam::beam_axis_points): the fewest equal
// elements no longer than the size.
const axisPoints: AxisPoints = (start, end, size) => {
  const length = Math.hypot(...start.map((value, k) => end[k] - value));
  const count = Math.max(1, Math.ceil(length / size));
  return Array.from(
    { length: count + 1 },
    (_, step) =>
      start.map(
        (value, k) => value + ((end[k] - value) * step) / count,
      ) as Vec3,
  );
};

// A tet (ids 0..3, element 0) and the beam meshed at 10 mm: nodes 4..7 at
// x = 0, 10, 20, 30, elements 1..3.
function mesh(): { nodes: Node[]; elements: Element[] } {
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
function chain(model: { nodes: Node[]; elements: Element[] }): {
  x: number[];
  ids: number[];
} {
  const at = new Map(model.nodes.map((node) => [node.id, node]));
  const next = new Map<number, number>();
  for (const element of model.elements)
    if (element.type === "CBEAM")
      next.set(element.nodeIds[0], element.nodeIds[1]);
  const ids = [4];
  for (let id = next.get(4); id !== undefined; id = next.get(id)) ids.push(id);
  return { x: ids.map((id) => (at.get(id) as Node).x), ids };
}

const none = new Map<number, string>();
const first100 = new Map([[100, "Coupling1"]]);

function withPoint(x: number, id = 100) {
  const model = mesh();
  model.nodes.push({ id, x, y: 5, z: 5 });
  return model;
}

test("a point strictly inside a beam's axis lies on that beam; its ends and points beside it do not", () => {
  expect(beamOnAxis([15, 5, 5], properties)).toBe(2);
  expect(beamOnAxis([15, 5 + 1e-9, 5], properties)).toBe(2);
  expect(beamOnAxis([0, 5, 5], properties)).toBeNull();
  expect(beamOnAxis([30, 5, 5], properties)).toBeNull();
  expect(beamOnAxis([15, 5.1, 5], properties)).toBeNull();
  expect(beamOnAxis([-1, 5, 5], properties)).toBeNull();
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

test("threading a coupling's node splits the beam's run around it at the beam's element size", () => {
  const threaded = threadBeamNode(
    withPoint(15),
    2,
    100,
    "Coupling1",
    none,
    axisPoints,
    200,
  );
  const { x, ids } = chain(threaded);
  expect(x).toEqual([0, 7.5, 15, 22.5, 30]);
  expect(ids[0]).toBe(4);
  expect(ids[2]).toBe(100);
  expect(ids[4]).toBe(7);
  // The tet is untouched, the old interior nodes are gone, no id is reused.
  expect(threaded.elements[0]).toEqual(mesh().elements[0]);
  expect(threaded.nodes.some((node) => node.id === 5 || node.id === 6)).toBe(
    false,
  );
  const elementIds = threaded.elements.map((element) => element.id);
  expect(new Set(elementIds).size).toBe(elementIds.length);
  const nodeIds = threaded.nodes.map((node) => node.id);
  expect(new Set(nodeIds).size).toBe(nodeIds.length);
  expect(
    threaded.elements.filter((element) => element.type === "CBEAM"),
  ).toHaveLength(4);
});

test("a coupling's node on an existing beam node takes that node's place", () => {
  const threaded = threadBeamNode(
    withPoint(10),
    2,
    100,
    "Coupling1",
    none,
    axisPoints,
    200,
  );
  expect(chain(threaded)).toEqual({ x: [0, 10, 20, 30], ids: [4, 100, 6, 7] });
  expect(threaded.nodes.some((node) => node.id === 5)).toBe(false);
});

test("another coupling's node bounds the run that is re-meshed", () => {
  const first = threadBeamNode(
    withPoint(10),
    2,
    100,
    "Coupling1",
    none,
    axisPoints,
    200,
  );
  first.nodes.push({ id: 101, x: 25, y: 5, z: 5 });
  const threaded = threadBeamNode(
    first,
    2,
    101,
    "Coupling2",
    first100,
    axisPoints,
    200,
  );
  expect(chain(threaded)).toEqual({
    x: [0, 10, 17.5, 25, 30],
    ids: [4, 100, chain(threaded).ids[2], 101, 7],
  });
  // The run from x = 0 to the other coupling's node keeps its element.
  expect(threaded.elements.find((element) => element.id === 1)).toEqual({
    id: 1,
    type: "CBEAM",
    nodeIds: [4, 100],
    propertyId: 2,
  });
});

test("two couplings cannot share one beam node", () => {
  const first = threadBeamNode(
    withPoint(10),
    2,
    100,
    "Coupling1",
    none,
    axisPoints,
    200,
  );
  first.nodes.push({ id: 101, x: 10, y: 5, z: 5 });
  expect(() =>
    threadBeamNode(first, 2, 101, "Coupling2", first100, axisPoints, 200),
  ).toThrow(/Coupling1/);
});

test("a node off the beam's axis is refused", () => {
  expect(() =>
    threadBeamNode(
      { ...mesh(), nodes: [...mesh().nodes, { id: 100, x: 15, y: 6, z: 5 }] },
      2,
      100,
      "Coupling1",
      none,
      axisPoints,
      200,
    ),
  ).toThrow(/axis/);
});

test("releasing a coupling's node leaves a plain beam node in its place", () => {
  const threaded = threadBeamNode(
    withPoint(15),
    2,
    100,
    "Coupling1",
    none,
    axisPoints,
    200,
  );
  const released = releaseBeamNode(threaded, 100, 300);
  const { x, ids } = chain(released);
  expect(x).toEqual([0, 7.5, 15, 22.5, 30]);
  expect(ids).not.toContain(100);
  expect(ids).toContain(300);
  // The coupling's node itself stays for the coupling to move or delete.
  expect(released.nodes.some((node) => node.id === 100)).toBe(true);
  // A node no beam uses is left as it is.
  expect(releaseBeamNode(mesh(), 0, 300)).toEqual(mesh());
});

test("a coupling's reference point on a beam's axis becomes that beam's node; one off every beam stays free", () => {
  const onBeam = placeReferenceOnBeam(
    withPoint(15),
    { refNodeId: 100, name: "Coupling1", point: [15, 5, 5] },
    [{ refNodeId: 100, name: "Coupling1" }],
    properties,
    axisPoints,
    200,
  );
  expect(chain(onBeam).ids).toContain(100);
  const free = withPoint(15);
  free.nodes[free.nodes.length - 1] = { id: 100, x: 15, y: 9, z: 5 };
  expect(
    placeReferenceOnBeam(
      free,
      { refNodeId: 100, name: "Coupling1", point: [15, 9, 5] },
      [{ refNodeId: 100, name: "Coupling1" }],
      properties,
      axisPoints,
      200,
    ),
  ).toBe(free);
  // A suppressed beam is in no mesh.
  expect(
    beamOnAxis([15, 5, 5], [{ id: 2, beamBody: beam, suppressed: true }]),
  ).toBeNull();
});

test("another coupling already on the beam bounds the run and cannot share the node", () => {
  const first = placeReferenceOnBeam(
    withPoint(10),
    { refNodeId: 100, name: "Coupling1", point: [10, 5, 5] },
    [{ refNodeId: 100, name: "Coupling1" }],
    properties,
    axisPoints,
    200,
  );
  first.nodes.push({ id: 101, x: 10, y: 5, z: 5 });
  expect(() =>
    placeReferenceOnBeam(
      first,
      { refNodeId: 101, name: "Coupling2", point: [10, 5, 5] },
      [
        { refNodeId: 100, name: "Coupling1" },
        { refNodeId: 101, name: "Coupling2" },
      ],
      properties,
      axisPoints,
      200,
    ),
  ).toThrow(/Coupling1.*Coupling2/);
});

test("the reference point's choices include the axis point of a beam through the picked surface, applied exactly", () => {
  // A strip 3 mm below the beam's axis, from x = 10 to 14 mm.
  const strip: Node[] = [
    { id: 0, x: 10, y: 3, z: 2 },
    { id: 1, x: 14, y: 3, z: 2 },
    { id: 2, x: 14, y: 7, z: 2 },
    { id: 3, x: 10, y: 7, z: 2 },
  ];
  const faces: Element[] = [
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
  // Without a beam, the centre alone.
  expect(
    referencePointOptions([{ nodeIds: [0, 1, 2, 3] }], strip, faces, []),
  ).toHaveLength(1);
});

test("a coupling at a beam node joins the beam to the bodies of the surface it grips", () => {
  const threaded = threadBeamNode(
    withPoint(15),
    2,
    100,
    "Coupling1",
    none,
    axisPoints,
    200,
  );
  const atBeam = { refNodeId: 100, faces: [{ nodeIds: [0, 1, 2] }] };
  expect(beamCoupledBodies([atBeam], threaded.elements)).toEqual([[1, 2]]);
  // A free reference point is no body's node.
  const free = { refNodeId: 999, faces: [{ nodeIds: [0, 1, 2] }] };
  expect(beamCoupledBodies([free], threaded.elements)).toEqual([]);
});
