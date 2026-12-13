// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where Fit view puts the camera so that what the viewport draws fills the
// part of the view nothing covers (KOF-631). The colour bar, the axis gizmo
// and the Fit view button lie over the canvas; the model is framed in the
// rectangle they leave free, centred there, not behind them.
//
// The camera's direction is fixed (fitViewOrientation); its position across
// and along that direction is solved for exactly. Under perspective a part's
// near end is drawn larger than its far end, so the centre of its bounding
// sphere is not the centre of its picture: centring the sphere left an
// isometric bar about 80 px right of the view's centre. Each drawn point p,
// in the camera's axes (right a, up b, forward w), is inside the view when
//   −tL ≤ (a − ca) / (w − cw) ≤ tR   and   −tB ≤ (b − cb) / (w − cw) ≤ tT,
// with t the tangents from the camera axis to the free rectangle's edges.
// Across, the points bound ca − tR·cw ≥ max(a − tR·w) and
// ca + tL·cw ≤ min(a + tL·w): the camera stands as close as both directions
// allow. In the direction that is then not tight it is moved across until the
// picture's extremes lie as far inside the free rectangle on one side as on
// the other; the picture's centre falls monotonically as the camera moves, so
// bisection finds it. An orthographic camera is the limit without depth,
// where the centre is found directly.
// No store or React imports; pure, so the fit is checked without a browser.
//
// TypeScript, not Rust: Fit view runs in every mode, before the Rust module
// has loaded, and works on the viewport's own pixel rectangle.

import type { FitViewInput } from "./fitView";

type Vec3 = [number, number, number];

/** A rectangle in the canvas's pixels, from its top left corner. */
export interface PixelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

/** How far the free rectangle lies in from each edge of the canvas (px). */
export interface Insets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The insets that keep the view clear of `covers` (rectangles over the
 * canvas, in its pixels). Each cover is cut off as the strip along the
 * canvas edge that costs the least share of the view: the colour bar at the
 * left edge as a left strip; the gizmo in a corner as a bottom strip on a
 * view taller than wide, a right strip otherwise. A cover outside the canvas
 * costs nothing.
 */
export function freeInsets(
  size: CanvasSize,
  covers: readonly PixelRect[],
): Insets {
  const insets: Insets = { left: 0, top: 0, right: 0, bottom: 0 };
  for (const cover of covers) {
    const left = Math.max(0, cover.left);
    const top = Math.max(0, cover.top);
    const right = Math.min(size.width, cover.right);
    const bottom = Math.min(size.height, cover.bottom);
    if (right <= left || bottom <= top) continue;
    const strips: [keyof Insets, number, number][] = [
      ["left", right, right / size.width],
      ["right", size.width - left, (size.width - left) / size.width],
      ["top", bottom, bottom / size.height],
      ["bottom", size.height - top, (size.height - top) / size.height],
    ];
    const [side, inset] = strips.reduce((best, strip) =>
      strip[2] < best[2] ? strip : best,
    );
    insets[side] = Math.max(insets[side], inset);
  }
  return insets;
}

export interface ViewFitInput {
  // Unit vectors: from what is framed towards the camera, and up on screen.
  direction: Vec3;
  up: Vec3;
  projection: "perspective" | "orthographic";
  // The perspective camera's vertical angle of view (degrees); for an
  // orthographic camera, the angle its view distance is measured with.
  fovDegrees: number;
  size: CanvasSize;
  insets: Insets;
  // The share of the free rectangle's half-width and half-height left empty
  // around the model on its tighter side.
  margin: number;
}

/** Where Fit view puts the camera: the orbit target, on the camera's axis,
 *  and the view distance it stands at (lib/projection placeCamera). */
export interface ViewFit {
  target: Vec3;
  distance: number;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(...a);
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** Visit every point the viewport draws: with a deformed result, the
 *  deformed nodes at the drawn scale and, when it shows, the undeformed
 *  overlay; otherwise the nodes and the CAD tessellation. */
export function forEachDrawnPoint(
  { nodes, stepSurface, deformed }: FitViewInput,
  visit: (x: number, y: number, z: number) => void,
): void {
  if (deformed !== null && deformed.scale !== 0) {
    const { displacements: u, scale, showUndeformed } = deformed;
    if (u.length !== 3 * nodes.length)
      throw new Error(
        `Fit view: the result has ${u.length / 3} displacements for ${nodes.length} nodes`,
      );
    nodes.forEach((n, i) => {
      visit(
        n.x + u[3 * i] * scale,
        n.y + u[3 * i + 1] * scale,
        n.z + u[3 * i + 2] * scale,
      );
      if (showUndeformed) visit(n.x, n.y, n.z);
    });
    return;
  }
  for (const n of nodes) visit(n.x, n.y, n.z);
  if (stepSurface) for (const [x, y, z] of stepSurface.points) visit(x, y, z);
}

// The tangents from the camera axis to the free rectangle's edges, shrunk by
// the margin: right, left, top, bottom, each positive on its own side.
function tangents(input: ViewFitInput): [number, number, number, number] {
  const { size, insets, margin, fovDegrees } = input;
  if (!(size.width > 0 && size.height > 0))
    throw new Error(`Fit view: viewport ${size.width}×${size.height} px`);
  const freeWidth = size.width - insets.left - insets.right;
  const freeHeight = size.height - insets.top - insets.bottom;
  if (!(freeWidth > 0 && freeHeight > 0))
    throw new Error(
      `Fit view: the overlays leave no part of the ${size.width}×${size.height} px view free`,
    );
  const vertical = Math.tan((fovDegrees * Math.PI) / 360);
  const horizontal = vertical * (size.width / size.height);
  const keep = 1 - margin;
  // From the centre of the canvas (tangent 0) to an edge at pixel x.
  const across = (x: number) => (2 * x) / size.width - 1;
  const down = (y: number) => 1 - (2 * y) / size.height;
  const right = across(size.width - insets.right) * horizontal;
  const left = -across(insets.left) * horizontal;
  const top = down(insets.top) * vertical;
  const bottom = -down(size.height - insets.bottom) * vertical;
  // Shrink about the free rectangle's own centre, so the margin is even.
  const shrink = (high: number, low: number): [number, number] => {
    const mid = (high - low) / 2;
    const half = ((high + low) / 2) * keep;
    return [mid + half, half - mid];
  };
  const [r, l] = shrink(right, left);
  const [t, b] = shrink(top, bottom);
  return [r, l, t, b];
}

const BISECTIONS = 60;

/**
 * Where across one screen direction the perspective camera at forward
 * position `cw` stands, within `[low, high]` (where every point is in view),
 * so that the picture's extremes along it, tangents (x − c) / (w − cw), lie
 * centred between the tangents `high` (positive side) and −`low`.
 */
function centreAcross(
  coordinates: readonly number[],
  depths: readonly number[],
  cw: number,
  tHigh: number,
  tLow: number,
  [low, high]: [number, number],
): number {
  const offCentre = (c: number) => {
    let most = -Infinity;
    let least = Infinity;
    for (let i = 0; i < coordinates.length; i++) {
      const tangent = (coordinates[i] - c) / (depths[i] - cw);
      most = Math.max(most, tangent);
      least = Math.min(least, tangent);
    }
    return most + least - (tHigh - tLow);
  };
  let below = Math.min(low, high);
  let above = Math.max(low, high);
  for (let step = 0; step < BISECTIONS; step++) {
    const mid = (below + above) / 2;
    if (offCentre(mid) > 0) below = mid;
    else above = mid;
  }
  return (below + above) / 2;
}

/**
 * The camera that frames every point `forEach` visits as tightly as the
 * free rectangle allows, centred in it, looking along −`direction`.
 * Throws when there is nothing to frame or no free rectangle.
 */
export function fitViewToPoints(
  forEach: (visit: (x: number, y: number, z: number) => void) => void,
  input: ViewFitInput,
): ViewFit {
  const forward = unit(input.direction.map((c) => -c) as Vec3);
  const right = unit(cross(forward, input.up));
  const up = cross(right, forward);
  const [tR, tL, tT, tB] = tangents(input);
  const perspective = input.projection === "perspective";
  // Perspective: the bounds of a − tR·w and so on; orthographic: of a, b.
  let maxRight = -Infinity;
  let minLeft = Infinity;
  let maxTop = -Infinity;
  let minBottom = Infinity;
  let nearest = Infinity;
  let farthest = -Infinity;
  const across: number[] = [];
  const upward: number[] = [];
  const depths: number[] = [];
  let count = 0;
  forEach((x, y, z) => {
    const point: Vec3 = [x, y, z];
    const side = dot(point, right);
    const height = dot(point, up);
    const depth = dot(point, forward);
    // The orthographic bounds are of the position across alone.
    const reach = perspective ? depth : 0;
    across.push(side);
    upward.push(height);
    depths.push(reach);
    maxRight = Math.max(maxRight, side - tR * reach);
    minLeft = Math.min(minLeft, side + tL * reach);
    maxTop = Math.max(maxTop, height - tT * reach);
    minBottom = Math.min(minBottom, height + tB * reach);
    nearest = Math.min(nearest, depth);
    farthest = Math.max(farthest, depth);
    count++;
  });
  if (count === 0) throw new Error("Fit view: the model draws nothing");
  const middle = (nearest + farthest) / 2;
  let ca: number;
  let cb: number;
  let distance: number;
  if (perspective) {
    // As close as both directions allow: the smaller forward position.
    const cw = Math.min(
      (minLeft - maxRight) / (tL + tR),
      (minBottom - maxTop) / (tB + tT),
    );
    ca = centreAcross(across, depths, cw, tR, tL, [
      maxRight + tR * cw,
      minLeft - tL * cw,
    ]);
    cb = centreAcross(upward, depths, cw, tT, tB, [
      maxTop + tT * cw,
      minBottom - tB * cw,
    ]);
    distance = middle - cw;
  } else {
    // maxRight and minLeft are the largest and smallest a here. The view
    // reaches t·distance across from its axis, as the perspective camera's
    // does in the target's plane.
    distance = Math.max(
      (maxRight - minLeft) / (tL + tR),
      (maxTop - minBottom) / (tB + tT),
    );
    ca = (maxRight + minLeft + (tL - tR) * distance) / 2;
    cb = (maxTop + minBottom + (tB - tT) * distance) / 2;
  }
  if (!(distance > 0 && Number.isFinite(distance)))
    throw new Error(
      "Fit view: the model has no extent across the view to frame",
    );
  const target: Vec3 = [0, 1, 2].map(
    (k) => ca * right[k] + cb * up[k] + middle * forward[k],
  ) as Vec3;
  return { target, distance };
}
