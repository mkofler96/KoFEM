// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam bodies in the app's TypeScript (KOF-552): which faces a body shares,
// why the engine refused it as a beam (in the user's language), where its end
// faces' nodes are, and that a load or support picked on a free end face
// reaches its end node.

import { expect, test } from "bun:test";
import {
  beamEndNodes,
  beamJoints,
  checkBeamBody,
  checkBeamEnds,
  freeBeamEndFaceNodes,
  sharedFacesOf,
  type BeamBody,
  type BeamRegionResult,
} from "../../src/lib/beamBodies";
import { rebuildSurfaceLoads } from "../../src/store/boundaryRebuild";
import type { NamedLoadGroup } from "../../src/store/boundaryGroups";
import type { Element, Node } from "../../src/store/geometrySlice";

const beam: BeamBody = {
  startFace: 4,
  endFace: 9,
  start: [0, 5, 5],
  end: [30, 5, 5],
  direction: [1, 0, 0],
  length: 30,
  sectionSize: 10,
  sectionVertices: [],
  sectionTriangles: [],
};
// A tet whose face 0-1-2 lies on CAD face 9, the beam's end x = 30, and a beam
// of two elements from x = 0 to x = 30.
const nodes: Node[] = [
  { id: 0, x: 30, y: 0, z: 0 },
  { id: 1, x: 30, y: 10, z: 0 },
  { id: 2, x: 30, y: 5, z: 10 },
  { id: 3, x: 40, y: 5, z: 5 },
  { id: 4, x: 0, y: 5, z: 5 },
  { id: 5, x: 15, y: 5, z: 5 },
  { id: 6, x: 30, y: 5, z: 5 },
];
const elements: Element[] = [
  { id: 0, type: "CTETRA", nodeIds: [0, 1, 2, 3], propertyId: 1 },
  { id: 1, type: "CBEAM", nodeIds: [4, 5], propertyId: 2 },
  { id: 2, type: "CBEAM", nodeIds: [5, 6], propertyId: 2 },
];
const properties = [{ id: 1 }, { id: 2, beamBody: beam }];
const mesh = {
  nodes,
  elements,
  surfaceTriangles: [[0, 1, 2]] as [number, number, number][],
  surfaceFaceIds: [9],
};

test("a body shares the faces of its joined interfaces, not of removed ones or suppressed bodies", () => {
  const interfaces = [
    { bodyA: 1, bodyB: 2, faceIds: [9, 3] },
    { bodyA: 2, bodyB: 3, faceIds: [7], removed: true as const },
    { bodyA: 2, bodyB: 4, faceIds: [8] },
    { bodyA: 1, bodyB: 3, faceIds: [5] },
  ];
  expect(sharedFacesOf(2, interfaces, new Set([4]))).toEqual([3, 9]);
});

const recognised: BeamRegionResult = {
  recognised: true,
  body: 2,
  startFace: 4,
  endFace: 9,
  start: [0, 5, 5],
  end: [30, 5, 5],
  direction: [1, 0, 0],
  length: 30,
  sectionFace: 4,
  sectionArea: 100,
  sectionSize: 10,
  slenderness: 3,
};

test("a prism joined at its end faces is a beam", () => {
  const check = checkBeamBody({ beam_region: () => recognised }, 2, [9]);
  expect(check.kind).toBe("beam");
});

test("a prism joined to another region along its side is refused, naming the face", () => {
  const check = checkBeamBody({ beam_region: () => recognised }, 2, [9, 12]);
  expect(check).toEqual({
    kind: "refused",
    message: expect.stringMatching(/face 12, which is not an end face/),
  });
});

test("the engine's refusal is told by its reason, naming the face", () => {
  const check = checkBeamBody(
    {
      beam_region: () => ({
        recognised: false,
        body: 3,
        reason: "side_curved",
        message: "A side face is curved along the length: …",
        endFaces: [2, 4],
        face: 7,
      }),
    },
    3,
    [],
  );
  expect(check).toEqual({
    kind: "refused",
    message: expect.stringMatching(/side face 7 is curved along the length/),
  });
});

test("each end face of a beam is the beam's node at its centroid", () => {
  expect(beamEndNodes(mesh, properties)).toEqual(
    new Map([
      [4, { body: 2, nodeId: 4 }],
      [9, { body: 2, nodeId: 6 }],
    ]),
  );
});

test("the end that meets a solid face joins it; the other end is free", () => {
  expect(beamJoints(mesh, properties)).toEqual([
    { endNodeId: 6, faceTriangles: [[0, 1, 2]] },
  ]);
  expect(freeBeamEndFaceNodes(mesh, properties)).toEqual(new Map([[4, [4]]]));
});

test("two beams that meet at an end face are refused", () => {
  expect(() =>
    checkBeamEnds(
      new Map([
        [2, beam],
        [3, { ...beam, startFace: 9, endFace: 11 }],
      ]),
    ),
  ).toThrow(/Beam bodies 2 and 3 meet at face 9/);
});

test("a force picked on a beam's free end face loads its end node", () => {
  const group: NamedLoadGroup = {
    id: 1,
    name: "Push",
    faces: [
      {
        nodeIds: [4],
        axis: "X",
        isMax: false,
        label: "",
        cadFaceId: 4,
        geometry: "face",
      },
    ],
    dof: 0,
    totalForce: 10,
    components: [10, 0, 0],
    kind: "force",
  };
  const [load] = rebuildSurfaceLoads([group], elements);
  expect(load.faces).toEqual([[4]]);
  expect(load.unmatchedSelections).toBe(0);
});
