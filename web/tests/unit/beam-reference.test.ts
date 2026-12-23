// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point on a beam's axis is a node of that beam
// (KOF-658): the parts without the Rust module — handing the node back when
// the coupling leaves, the bodies such a coupling joins, and the point a
// picked "Place at" option applies. The geometry is tested in Rust
// (crates/kofem-fem/tests/beam_axis_node.rs) and through the module in
// tests/integration/beam-reference.test.mjs.

import { expect, test } from "bun:test";
import {
  beamCoupledBodies,
  releaseBeamNode,
} from "../../src/lib/beamReference";
import {
  appliedReferencePoint,
  type ReferencePointOption,
} from "../../src/lib/coupling";
import type { Element, Node } from "../../src/store/geometrySlice";

// A tet (ids 0..3, element 0) and a beam along x through coupling node 100
// at x = 15: nodes 4, 100, 7 at x = 0, 15, 30, elements 1 and 2.
function threaded(): { nodes: Node[]; elements: Element[] } {
  return {
    nodes: [
      { id: 0, x: 0, y: 0, z: 0 },
      { id: 1, x: 1, y: 0, z: 0 },
      { id: 2, x: 0, y: 1, z: 0 },
      { id: 3, x: 0, y: 0, z: 1 },
      { id: 4, x: 0, y: 5, z: 5 },
      { id: 100, x: 15, y: 5, z: 5 },
      { id: 7, x: 30, y: 5, z: 5 },
    ],
    elements: [
      { id: 0, type: "CTETRA", nodeIds: [0, 1, 2, 3], propertyId: 1 },
      { id: 1, type: "CBEAM", nodeIds: [4, 100], propertyId: 2 },
      { id: 2, type: "CBEAM", nodeIds: [100, 7], propertyId: 2 },
    ],
  };
}

test("releasing a coupling's node leaves a plain beam node in its place", () => {
  const released = releaseBeamNode(threaded(), 100, 300);
  expect(released.elements.slice(1).map((element) => element.nodeIds)).toEqual([
    [4, 300],
    [300, 7],
  ]);
  expect(released.nodes.find((node) => node.id === 300)).toEqual({
    id: 300,
    x: 15,
    y: 5,
    z: 5,
  });
  // The coupling's node itself stays for the coupling to move or delete.
  expect(released.nodes.some((node) => node.id === 100)).toBe(true);
  // A node no beam uses is left as it is.
  expect(releaseBeamNode(threaded(), 0, 300)).toEqual(threaded());
});

test("a coupling at a beam node joins the beam to the bodies of the surface it grips", () => {
  const { elements } = threaded();
  const atBeam = { refNodeId: 100, faces: [{ nodeIds: [0, 1, 2] }] };
  expect(beamCoupledBodies([atBeam], elements)).toEqual([[1, 2]]);
  // A free reference point is no body's node.
  const free = { refNodeId: 999, faces: [{ nodeIds: [0, 1, 2] }] };
  expect(beamCoupledBodies([free], elements)).toEqual([]);
});

test("a picked beam-axis option is applied exactly, any other as the boxes show it", () => {
  const centre: ReferencePointOption = {
    label: "Selection centre",
    point: [4.999999999999999, 2, 2],
    size: 10,
  };
  expect(appliedReferencePoint(centre)).toEqual([5, 2, 2]);
  const axis: ReferencePointOption = {
    label: "Beam axis (body 2)",
    point: [12.000000000000002, 13.1, 4],
    size: 10,
    beam: 2,
  };
  expect(appliedReferencePoint(axis)).toEqual([12.000000000000002, 13.1, 4]);
});
