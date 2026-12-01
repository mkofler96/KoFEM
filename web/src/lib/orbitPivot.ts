// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Rotating the view about a chosen point (KOF-345): the model point under the
// cursor when a drag starts, so the part turns about what the user looks at
// instead of about the orbit target, which may lie in empty space or wherever
// a pan left it.
//
// OrbitControls always looks at its target, so moving the target to the pivot
// would make the view jump. Instead the camera, its orientation and the target
// turn together as one rigid body about the pivot: nothing jumps, and the
// controls still look at their target afterwards, so panning, zooming and the
// view gizmo carry on from the new pose.

import { Quaternion, Vector3 } from "three";
import type { Camera } from "three";

// The world's up direction: the view's vertical while it is upright.
// `camera.up` follows the view instead, and points down while it is upside
// down (see orbitAboutPivot).
export const WORLD_UP: Readonly<Vector3> = new Vector3(0, 1, 0);

const offset = new Vector3();
const right = new Vector3();
const screenUp = new Vector3();
const axis = new Vector3();
const turn = new Quaternion();
const tilt = new Quaternion();

/**
 * Turn `camera` and `target` about `pivot`: by `-polar` about the camera's
 * right axis, then by `-azimuth` about the view's vertical, `camera.up`, the
 * axis and signs OrbitControls uses for the same drag. Mutates `camera` and
 * `target`.
 *
 * The vertical is the up axis Fit view set: the world's up for a 3D model,
 * the plane's v axis for a 2D one (KOF-535), which is horizontal for a
 * vertical plane.
 *
 * The tilt has no limit: it carries the view over the top or bottom and on
 * round, and the view turns upside down (KOF-420). OrbitControls look at their
 * target along `camera.up`, so `camera.up` is reversed while the view is
 * upside down; otherwise their next update would turn the view upright again.
 * The sideways turn is about `camera.up`, so a drag to the right turns the
 * view the same way on screen either way.
 */
export function orbitAboutPivot(
  camera: Camera,
  target: Vector3,
  pivot: Vector3,
  azimuth: number,
  polar: number,
): void {
  if (camera.position.equals(target))
    throw new Error("orbitAboutPivot: the camera sits on its target");

  axis.copy(camera.up).normalize();
  right.set(1, 0, 0).applyQuaternion(camera.quaternion);
  tilt.setFromAxisAngle(right, -polar);
  turn.setFromAxisAngle(axis, -azimuth).multiply(tilt);

  offset.subVectors(camera.position, pivot).applyQuaternion(turn);
  camera.position.copy(pivot).add(offset);
  offset.subVectors(target, pivot).applyQuaternion(turn);
  target.copy(pivot).add(offset);
  camera.quaternion.premultiply(turn);
  camera.updateMatrixWorld();

  // Upside down, the screen's up points against the axis; exactly at the top
  // or bottom view it is perpendicular to it, and camera.up stays as it was.
  screenUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
  const upright = screenUp.dot(axis);
  if (upright < 0) camera.up.copy(axis).negate();
}

/**
 * The turn for a drag of (dx, dy) pixels in a viewport `heightPx` tall: a
 * drag across the full height turns a full circle, as in OrbitControls.
 */
export function orbitAngles(
  dx: number,
  dy: number,
  heightPx: number,
): { azimuth: number; polar: number } {
  if (!(heightPx > 0))
    throw new Error(`orbitAngles: viewport height ${heightPx} px`);
  return {
    azimuth: (2 * Math.PI * dx) / heightPx,
    polar: (2 * Math.PI * dy) / heightPx,
  };
}
