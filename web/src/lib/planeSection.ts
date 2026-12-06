// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The cut-plane preview of a 2D body's basis prompt (KOF-522): where the
// plane lies across the part, and the outline of the body's section, before
// the engine measures and meshes it (lib/planeBasis). The outline is the
// Rust section cut (sectionCut, crates/kofem-fem/src/section.rs) of the
// body's display tessellation, in a frame whose third axis is the plane's
// normal. The Rust module must be loaded first (loadFemModule).

import { sectionCut } from "../wasm/fem/kofem_wasm.js";
import type { Vec3 } from "./cadFaceProperties";

/** An orthonormal frame (u, v, normal) about a plane's normal: u the
 *  coordinate axis least aligned with the normal, made perpendicular to it,
 *  v = normal × u. The preview draws the same outline and plane in any such
 *  frame; the 2D model's own frame is the engine's (lib/planeBasis). Throws
 *  for a zero normal. */
export function frameAbout(normal: Vec3): { u: Vec3; v: Vec3; normal: Vec3 } {
  const length = Math.hypot(...normal);
  if (!(length > 0)) throw new Error("A plane needs a normal that is not 0");
  const n: Vec3 = [normal[0] / length, normal[1] / length, normal[2] / length];
  let axis = 0;
  for (let k = 1; k < 3; k++) if (Math.abs(n[k]) < Math.abs(n[axis])) axis = k;
  const axisVector: Vec3 = [0, 0, 0];
  axisVector[axis] = 1;
  const along = n[axis];
  const raw: Vec3 = [
    axisVector[0] - along * n[0],
    axisVector[1] - along * n[1],
    axisVector[2] - along * n[2],
  ];
  const size = Math.hypot(...raw);
  const uAxis: Vec3 = [raw[0] / size, raw[1] / size, raw[2] / size];
  const vAxis: Vec3 = [
    n[1] * uAxis[2] - n[2] * uAxis[1],
    n[2] * uAxis[0] - n[0] * uAxis[2],
    n[0] * uAxis[1] - n[1] * uAxis[0],
  ];
  return { u: uAxis, v: vAxis, normal: n };
}

const dot = (a: readonly number[], b: readonly number[]) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The extent of `points` along `normal` (unit or not, measured per unit
 *  normal): where an offset slider for the plane n·p = offset runs. */
export function offsetRange(
  points: readonly Vec3[],
  normal: Vec3,
): { min: number; max: number } | null {
  if (points.length === 0) return null;
  const { normal: n } = frameAbout(normal);
  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    const level = dot(p, n);
    min = Math.min(min, level);
    max = Math.max(max, level);
  }
  return { min, max };
}

/** The plane n·p = offset as two triangles spanning `points` with a 5 %
 *  margin, for drawing (a flat xyz position array). */
export function planeRectangle(
  points: readonly Vec3[],
  normal: Vec3,
  offset: number,
): Float32Array {
  const { u, v, normal: n } = frameAbout(normal);
  let u0 = Infinity,
    u1 = -Infinity,
    v0 = Infinity,
    v1 = -Infinity;
  for (const p of points) {
    u0 = Math.min(u0, dot(p, u));
    u1 = Math.max(u1, dot(p, u));
    v0 = Math.min(v0, dot(p, v));
    v1 = Math.max(v1, dot(p, v));
  }
  const margin = 0.05 * Math.max(u1 - u0, v1 - v0);
  u0 -= margin;
  u1 += margin;
  v0 -= margin;
  v1 += margin;
  const corner = (a: number, b: number) =>
    [0, 1, 2].map((k) => a * u[k] + b * v[k] + offset * n[k]);
  return new Float32Array([
    ...corner(u0, v0),
    ...corner(u1, v0),
    ...corner(u1, v1),
    ...corner(u0, v0),
    ...corner(u1, v1),
    ...corner(u0, v1),
  ]);
}

/** The outline of the section of a triangulated surface by the plane
 *  n·p = offset, as line segments (two xyz points each). */
export function sectionOutline(
  points: readonly Vec3[],
  triangles: readonly (readonly [number, number, number])[],
  normal: Vec3,
  offset: number,
): Float32Array {
  const { u, v, normal: n } = frameAbout(normal);
  const inFrame = new Float64Array(points.length * 3);
  points.forEach((p, i) => {
    inFrame[3 * i] = dot(p, u);
    inFrame[3 * i + 1] = dot(p, v);
    inFrame[3 * i + 2] = dot(p, n);
  });
  // The outline carries no field: a zero at every triangle corner.
  const corners = Uint32Array.from(triangles.flat());
  const cut = sectionCut(
    inFrame,
    new Float64Array(corners.length),
    new Uint32Array(0),
    new Uint32Array(0),
    corners,
    2,
    offset,
    false,
  );
  const lines = cut.linePoints;
  cut.free();
  const out = new Float32Array(lines.length);
  for (let i = 0; i < lines.length; i += 3)
    for (let k = 0; k < 3; k++)
      out[i + k] = lines[i] * u[k] + lines[i + 1] * v[k] + lines[i + 2] * n[k];
  return out;
}
