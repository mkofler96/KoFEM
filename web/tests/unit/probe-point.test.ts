// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A probe typed at a point on a 2D model asks only for the coordinates in
// the model's plane (KOF-631); the plane gives the third.

import { describe, expect, test } from "bun:test";
import { probePoint, probePointAxes } from "../../src/lib/resultProbe";

const across = (normal: [number, number, number], at: number) => ({
  normal,
  origin: normal.map((c) => Math.abs(c) * at) as [number, number, number],
});

describe("a probe at a typed point", () => {
  test("a 3D model asks for x, y and z", () => {
    expect(probePointAxes(null)).toEqual(["x", "y", "z"]);
    expect(probePoint(null, [1, 2, 3])).toEqual([1, 2, 3]);
  });

  test("a 2D model in the plane z = 1 asks for x and y only", () => {
    const plane = across([0, 0, 1], 1);
    expect(probePointAxes(plane)).toEqual(["x", "y"]);
    expect(probePoint(plane, [4, 5])).toEqual([4, 5, 1]);
  });

  test("a 2D model across y asks for x and z", () => {
    const plane = across([0, -1, 0], 7);
    expect(probePointAxes(plane)).toEqual(["x", "z"]);
    expect(probePoint(plane, [4, 5])).toEqual([4, 7, 5]);
  });

  test("a tilted 2D model asks for all three", () => {
    const tilt = Math.SQRT1_2;
    const plane = {
      normal: [tilt, tilt, 0] as [number, number, number],
      origin: [0, 0, 0] as [number, number, number],
    };
    expect(probePointAxes(plane)).toEqual(["x", "y", "z"]);
  });

  test("refuses a point with the wrong number of coordinates", () => {
    expect(() => probePoint(across([0, 0, 1], 0), [1, 2, 3])).toThrow(
      /needs x, y/,
    );
  });
});
