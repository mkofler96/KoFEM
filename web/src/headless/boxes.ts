// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the bodies or CAD faces of a tessellation are.

import type { Vec3 } from "../lib/cadFaceProperties";

export interface Box {
  from: Vec3;
  to: Vec3;
}

/** The box around the triangles of each id. */
export function boxes(
  { points, triangles }: { points: Vec3[]; triangles: number[][] },
  ids: number[],
): Map<number, Box> {
  const found = new Map<number, Box>();
  triangles.forEach((corners, index) => {
    const box = found.get(ids[index]) ?? {
      from: [Infinity, Infinity, Infinity],
      to: [-Infinity, -Infinity, -Infinity],
    };
    for (const corner of corners)
      points[corner].forEach((value, i) => {
        box.from[i] = Math.min(box.from[i], value);
        box.to[i] = Math.max(box.to[i], value);
      });
    found.set(ids[index], box);
  });
  return found;
}

/** To a hundredth of a millimetre. */
export const short = (values: readonly number[]): number[] =>
  values.map((value) => Number(value.toFixed(2)));
