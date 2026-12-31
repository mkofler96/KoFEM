// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which axis of the model points up on screen: y, or what the page around
// KoFEM names (src/lib/upAxis.ts).

import { expect, test } from "bun:test";
import { Vector3 } from "three";
import { upAxisIn } from "../../src/lib/embedded";
import { asSeen } from "../../src/lib/upAxis";

test("y is up, unless the host names z", () => {
  expect(upAxisIn("?embed&lang=de")).toBe("y");
  expect(upAxisIn("?embed&up=y")).toBe("y");
  expect(upAxisIn("?embed&lang=de&up=z")).toBe("z");
});

test("an axis KoFEM cannot put up is refused", () => {
  for (const up of ["x", "", "Z"])
    expect(() => upAxisIn(`?embed&up=${up}`)).toThrow(`up=${up}`);
});

test("the scene around the model looks the same from (1, 1, 1) with either axis up", () => {
  const light = [8, 10, 7] as const;
  expect(asSeen(light, "y")).toEqual([8, 10, 7]);
  // The height goes to z, and the axes keep their handedness.
  const [x, y, z] = asSeen(light, "z");
  expect(z).toBe(10);
  const eye = new Vector3(1, 1, 1);
  const rightOf = (up: Vector3) => up.clone().cross(eye);
  expect(new Vector3(x, y, z).dot(rightOf(new Vector3(0, 0, 1)))).toBe(
    new Vector3(...light).dot(rightOf(new Vector3(0, 1, 0))),
  );
});
