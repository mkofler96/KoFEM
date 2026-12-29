// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The CAD face a point names, on the display tessellation. A study file
// (lib/study) and the recipes of the published examples (examples/validation)
// pick their faces by it.

import type { Vec3 } from "./cadFaceProperties";
import { areNumbers } from "./checkedValues";
import { TESSELLATION_OPTIONS } from "./engineOptions";

/** The tessellation's chord tolerance, relative to the model size. */
export const DEFLECTION_RELATIVE = TESSELLATION_OPTIONS.deflection_relative;

export interface FacedSurface {
  points: Vec3[];
  triangles: [number, number, number][];
  /** The CAD face of each triangle. */
  faceIds: number[];
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const along = (from: Vec3, to: Vec3, by: number): Vec3 => [
  from[0] + by * to[0],
  from[1] + by * to[1],
  from[2] + by * to[2],
];

/**
 * Distance from p to triangle abc (closest point by Voronoi region, Ericson,
 * Real-Time Collision Detection §5.1.5).
 */
export function triangleDistance(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  const vc = d1 * d4 - d3 * d2;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  let closest: Vec3;
  if (d1 <= 0 && d2 <= 0) closest = a;
  else if (d3 >= 0 && d4 <= d3) closest = b;
  else if (d6 >= 0 && d5 <= d6) closest = c;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0)
    closest = along(a, ab, d1 / (d1 - d3));
  else if (vb <= 0 && d2 >= 0 && d6 <= 0)
    closest = along(a, ac, d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
    closest = along(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  else {
    const denom = 1 / (va + vb + vc);
    closest = along(along(a, ab, vb * denom), ac, vc * denom);
  }
  return Math.sqrt(dot(sub(p, closest), sub(p, closest)));
}

/** Bounding-box diagonal of points: the "model size". */
export function modelSize(points: Vec3[]): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/** The distance from `at` to the nearest triangle of every face, nearest first. */
export function faceDistances(
  { points, triangles, faceIds }: FacedSurface,
  at: Vec3,
): [face: number, distance: number][] {
  if (triangles.length !== faceIds.length)
    throw new Error(
      `faceDistances: ${triangles.length} triangles but ${faceIds.length} face ids`,
    );
  const best = new Map<number, number>();
  triangles.forEach(([i, j, k], t) => {
    const distance = triangleDistance(at, points[i], points[j], points[k]);
    const prev = best.get(faceIds[t]);
    if (prev === undefined || distance < prev) best.set(faceIds[t], distance);
  });
  return [...best].sort((x, y) => x[1] - y[1]);
}

/**
 * The CAD face (1-based) `at` names: the one face of the display tessellation
 * within its chordal deflection (DEFLECTION_RELATIVE × model size) of the
 * point. The facets of a curved face cut inside it by up to that deflection,
 * so on a large model they can pass within it of a narrow face beside them
 * (the 40 mm rim of a 10 m shell); faces more than half the deflection farther
 * than the nearest one do not count. Throws when no face, or more than one (a
 * point on or near an edge), is left.
 */
export function resolveFaceAt(surface: FacedSurface, at: Vec3): number {
  if (!areNumbers(at, 3))
    throw new Error(
      `resolveFaceAt: expected a point, got ${JSON.stringify(at)}`,
    );
  const tol = DEFLECTION_RELATIVE * modelSize(surface.points);
  const dist = faceDistances(surface, at);
  const closest = dist.length > 0 ? dist[0][1] : Infinity;
  const near = dist
    .filter(([, d]) => d <= tol && d <= closest + tol / 2)
    .map(([id]) => id);
  if (near.length !== 1) {
    const nearest = dist
      .slice(0, 3)
      .map(([id, d]) => `face ${id} at ${d.toPrecision(3)} mm`)
      .join(", ");
    throw new Error(
      `the point [${at.join(", ")}] must lie on exactly one CAD face (within ${tol.toPrecision(3)} mm), ` +
        `found ${near.length ? `faces [${near.join(", ")}]` : "none"}; nearest: ${nearest}`,
    );
  }
  return near[0];
}

/**
 * A point that names the CAD face to resolveFaceAt: the middle of one of its
 * triangles, the largest that is clear of the other faces. Null for a face so
 * narrow that no triangle's middle names it alone.
 */
export function pointOnFace(surface: FacedSurface, face: number): Vec3 | null {
  const { points, triangles, faceIds } = surface;
  const own = triangles
    .filter((_, index) => faceIds[index] === face)
    .map((corners) => {
      const [a, b, c] = corners.map((corner) => points[corner]);
      const ab = sub(b, a);
      const ac = sub(c, a);
      const doubleArea = Math.sqrt(
        Math.max(0, dot(ab, ab) * dot(ac, ac) - dot(ab, ac) ** 2),
      );
      const middle: Vec3 = [
        (a[0] + b[0] + c[0]) / 3,
        (a[1] + b[1] + c[1]) / 3,
        (a[2] + b[2] + c[2]) / 3,
      ];
      return { doubleArea, middle };
    })
    .sort((one, other) => other.doubleArea - one.doubleArea);
  const tolerance = DEFLECTION_RELATIVE * modelSize(points);
  // The largest few: the rest of a face is no clearer than they are.
  for (const { middle } of own.slice(0, 8)) {
    const near = faceDistances(surface, middle).filter(
      ([, distance]) => distance <= tolerance,
    );
    if (near.length === 1 && near[0][0] === face) return middle;
  }
  return null;
}
