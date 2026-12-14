// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where Fit view puts the camera so that what the viewport draws fills the
// part of the view nothing covers (KOF-631). The colour bar, the axis gizmo
// and the Fit view button lie over the canvas; the model is framed in the
// rectangle they leave free, centred there, not behind them.
//
// The camera looks at the centre of the drawn points' box from the fixed
// direction of fitViewOrientation, so the view still turns about the model's
// centre, and stands where the box's sphere fills the free rectangle's
// narrower side, so a turn to another view keeps the model in it. Under
// perspective a part's near end is drawn larger than its far end, so the box
// centre is not the centre of its picture: centring the box left an
// isometric bar about 80 px right of the view's centre. So the picture is
// measured: each point, at (a, b) across the view and w along it from the
// box centre, is drawn at the tangents a / (w + d), b / (w + d) from the
// camera axis at view distance d (a / d, b / d for an orthographic camera),
// and the picture is moved as a whole until its centre is the free
// rectangle's (the camera's view offset). No store or React imports; pure,
// so the fit is checked without a browser.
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

/**
 * Where Fit view puts the camera: the orbit target (the drawn points' box
 * centre), the view distance from it (lib/projection placeCamera), and how
 * far the picture is moved on the canvas (px, right and down) so that its
 * centre is the free rectangle's.
 */
export interface ViewFit {
  target: Vec3;
  distance: number;
  shift: [number, number];
}

/**
 * The camera that frames every point `forEach` visits in the free
 * rectangle, centred there, looking along −`direction` at the points' box
 * centre from where the box's sphere fills the free rectangle's narrower
 * side. Throws when there is nothing to
 * frame, the points have no extent across the view, or the overlays leave
 * no free rectangle.
 */
export function fitViewToPoints(
  forEach: (visit: (x: number, y: number, z: number) => void) => void,
  input: ViewFitInput,
): ViewFit {
  const { size, insets } = input;
  if (!(size.width > 0 && size.height > 0))
    throw new Error(`Fit view: viewport ${size.width}×${size.height} px`);
  const freeWidth = size.width - insets.left - insets.right;
  const freeHeight = size.height - insets.top - insets.bottom;
  if (!(freeWidth > 0 && freeHeight > 0))
    throw new Error(
      `Fit view: the overlays leave no part of the ${size.width}×${size.height} px view free`,
    );
  const forward = unit(input.direction.map((c) => -c) as Vec3);
  const right = unit(cross(forward, input.up));
  const up = cross(right, forward);

  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  forEach((x, y, z) => {
    xs.push(x);
    ys.push(y);
    zs.push(z);
  });
  if (xs.length === 0) throw new Error("Fit view: the model draws nothing");
  const mid = (values: number[]) =>
    (Math.min(...values) + Math.max(...values)) / 2;
  const target: Vec3 = [mid(xs), mid(ys), mid(zs)];
  const across: number[] = [];
  const upward: number[] = [];
  const depths: number[] = [];
  xs.forEach((x, i) => {
    const offset: Vec3 = [x - target[0], ys[i] - target[1], zs[i] - target[2]];
    across.push(dot(offset, right));
    upward.push(dot(offset, up));
    depths.push(dot(offset, forward));
  });

  // Tangent (perspective) or length per view distance (orthographic) from
  // the canvas centre to its edges.
  const vertical = Math.tan((input.fovDegrees * Math.PI) / 360);
  const horizontal = vertical * (size.width / size.height);
  // The picture at view distance d, in those units: its extremes across and
  // up.
  const perspective = input.projection === "perspective";
  const picture = (d: number) => {
    let left = Infinity;
    let rightmost = -Infinity;
    let bottom = Infinity;
    let top = -Infinity;
    for (let i = 0; i < across.length; i++) {
      const scale = perspective ? 1 / (depths[i] + d) : 1 / d;
      left = Math.min(left, across[i] * scale);
      rightmost = Math.max(rightmost, across[i] * scale);
      bottom = Math.min(bottom, upward[i] * scale);
      top = Math.max(top, upward[i] * scale);
    }
    return { left, right: rightmost, bottom, top };
  };
  // The box's sphere fills the free rectangle's narrower side: the cone a
  // perspective camera sees a sphere of radius R in from distance d has the
  // half-angle asin(R / d), which every point in the sphere lies within; an
  // orthographic view reaches t·d across.
  const radius =
    Math.hypot(
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
      Math.max(...zs) - Math.min(...zs),
    ) / 2;
  const room = Math.min(
    (freeWidth / size.width) * horizontal,
    (freeHeight / size.height) * vertical,
  );
  const distance = perspective
    ? radius * Math.sqrt(1 + 1 / (room * room))
    : radius / room;
  if (!(distance > 0 && Number.isFinite(distance)))
    throw new Error(
      "Fit view: the model has no extent across the view to frame",
    );

  // Move the picture's centre onto the free rectangle's (px, right, down).
  const drawn = picture(distance);
  const toPixelsAcross = size.width / 2 / horizontal;
  const toPixelsUp = size.height / 2 / vertical;
  const pictureX =
    size.width / 2 + ((drawn.left + drawn.right) / 2) * toPixelsAcross;
  const pictureY =
    size.height / 2 - ((drawn.bottom + drawn.top) / 2) * toPixelsUp;
  const freeX = insets.left + freeWidth / 2;
  const freeY = insets.top + freeHeight / 2;
  return { target, distance, shift: [freeX - pictureX, freeY - pictureY] };
}
