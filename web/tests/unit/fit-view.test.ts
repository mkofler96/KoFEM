// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Fit view frames what the viewport draws (KOF-385): with a deformed result
// shown, the deformed shape at the scale the scene draws it with, and the
// undeformed overlay when that is visible. Without a result, or at scale 0,
// the undeformed model and the CAD tessellation as before.

import { expect, test } from "bun:test";
import {
  boundingSphere,
  fitViewBox,
  fitViewOrientation,
  nodeFrame,
  NODE_FRAME_SHARE,
} from "../../src/lib/fitView";

// A 10 mm bar along x whose tip node moves 4 mm down in y.
const nodes = [
  { x: 0, y: 0, z: 0 },
  { x: 10, y: 0, z: 0 },
  { x: 10, y: 1, z: 1 },
];
const displacements = new Float64Array([0, 0, 0, 0, -4, 0, 0, -4, 0]);
const stepSurface = {
  points: [
    [0, 0, 0],
    [10, 2, 1],
  ] as [number, number, number][],
};

test("the faces left out of the bodies are framed too", () => {
  const openSurface = { leftOut: [0, 0, 0, 90, 0, 0, 0, 0, 0] };
  const box = fitViewBox({
    nodes: [],
    stepSurface: { ...stepSurface, openSurface },
    deformed: null,
  });
  expect(box?.max[0]).toBe(90);
});

test("without a result, Fit view frames the nodes and the CAD tessellation", () => {
  expect(fitViewBox({ nodes, stepSurface, deformed: null })).toEqual({
    min: [0, 0, 0],
    max: [10, 2, 1],
  });
});

test("at scale 0, Fit view frames what it frames without a result", () => {
  const box = fitViewBox({
    nodes,
    stepSurface,
    deformed: { displacements, scale: 0, showUndeformed: false },
  });
  expect(box).toEqual({ min: [0, 0, 0], max: [10, 2, 1] });
});

test("with a deformed result and the undeformed overlay, Fit view frames both", () => {
  const box = fitViewBox({
    nodes,
    stepSurface,
    deformed: { displacements, scale: 2, showUndeformed: true },
  });
  // The tip moves 8 mm down; the undeformed nodes reach y = 1.
  expect(box).toEqual({ min: [0, -8, 0], max: [10, 1, 1] });
});

test("with the undeformed overlay hidden, Fit view frames the deformed shape alone", () => {
  const box = fitViewBox({
    nodes,
    stepSurface,
    deformed: { displacements, scale: 2, showUndeformed: false },
  });
  expect(box).toEqual({ min: [0, -8, 0], max: [10, 0, 1] });
});

test("an empty model has nothing to frame", () => {
  expect(fitViewBox({ nodes: [], stepSurface: null, deformed: null })).toBe(
    null,
  );
});

test("a displacement field that does not match the nodes is an error", () => {
  expect(() =>
    fitViewBox({
      nodes,
      stepSurface: null,
      deformed: {
        displacements: new Float64Array(3),
        scale: 1,
        showUndeformed: true,
      },
    }),
  ).toThrow(/3 nodes/);
});

// Results → Show (KOF-495) frames one node as drawn: on the deformed shape at
// the drawn scale, with a share of the model around it.
test("framing a node centres it as drawn, deformed at the drawn scale", () => {
  const input = {
    nodes,
    stepSurface,
    deformed: { displacements, scale: 2, showUndeformed: true },
  };
  const frame = nodeFrame(input, 1);
  expect(frame.center).toEqual([10, -8, 0]);
  const halfDiagonal = Math.sqrt(10 ** 2 + 9 ** 2 + 1 ** 2) / 2;
  expect(frame.radius).toBeCloseTo(NODE_FRAME_SHARE * halfDiagonal, 12);
  expect(NODE_FRAME_SHARE).toBeLessThan(1);
});

test("framing a node of the undeformed model centres it where it is", () => {
  const frame = nodeFrame({ nodes, stepSurface: null, deformed: null }, 2);
  expect(frame.center).toEqual([10, 1, 1]);
});

test("framing a node the model does not have is refused", () => {
  expect(() =>
    nodeFrame({ nodes, stepSurface: null, deformed: null }, 3),
  ).toThrow(/node 3/);
});

// Fit view and Show frame the same sphere around a box.
test("the sphere around a box is centred on it, with half its diagonal", () => {
  const sphere = boundingSphere({ min: [0, 0, 0], max: [2, 4, 4] });
  expect(sphere).toEqual({ center: [1, 2, 2], radius: 3 });
});

test("a box without extent has no sphere to frame", () => {
  expect(() => boundingSphere({ min: [5, 5, 5], max: [5, 5, 5] })).toThrow(
    /nothing to frame/,
  );
});

// KOF-535
test("Fit view looks at a 3D model from the isometric direction, upright", () => {
  const s3 = 1 / Math.sqrt(3);
  expect(fitViewOrientation(null)).toEqual({
    direction: [s3, s3, s3],
    up: [0, 1, 0],
  });
});

test("Fit view looks at a 2D model along its plane's normal, v up", () => {
  // A cut plane with normal x: the engine's frame has u = y, v = z.
  const frame = {
    origin: [5, 0, 0] as [number, number, number],
    u: [0, 1, 0] as [number, number, number],
    v: [0, 0, 1] as [number, number, number],
    normal: [1, 0, 0] as [number, number, number],
  };
  expect(fitViewOrientation(frame)).toEqual({
    direction: [1, 0, 0],
    up: [0, 0, 1],
  });
});
