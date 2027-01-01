// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import { piecesOf } from "../../src/lib/shapePieces";

type Corner = [number, number, number];
/** A closed box, its faces seen from outside, or from inside as a void's are. */
function box([x, y, z]: Corner, size: number, isVoid = false): Corner[][] {
  const at = (i: number): Corner => [
    x + (i & 1 ? size : 0),
    y + (i & 2 ? size : 0),
    z + (i & 4 ? size : 0),
  ];
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  return quads.flatMap(([a, b, c, d]) =>
    [
      [a, b, c],
      [a, c, d],
    ].map((corners) => (isVoid ? corners.reverse() : corners).map(at)),
  );
}
function stl(triangles: Corner[][]): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(84 + 50 * triangles.length));
  view.setUint32(80, triangles.length, true);
  triangles.forEach((corners, t) =>
    corners
      .flat()
      .forEach((value, i) =>
        view.setFloat32(84 + 50 * t + 12 + 4 * i, value, true),
      ),
  );
  return view.buffer;
}

test("a shape in one piece is one, also with a hollow in it", () => {
  expect(piecesOf(stl(box([0, 0, 0], 10)))).toBe(1);
  expect(
    piecesOf(stl([...box([0, 0, 0], 10), ...box([3, 3, 3], 2, true)])),
  ).toBe(1);
});

test("what does not touch is counted, and a shared corner does not join", () => {
  expect(piecesOf(stl([...box([0, 0, 0], 10), ...box([20, 0, 0], 1)]))).toBe(2);
  expect(piecesOf(stl([...box([0, 0, 0], 10), ...box([10, 10, 10], 5)]))).toBe(
    2,
  );
});
