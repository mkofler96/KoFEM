// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Vector3, type Camera, type Object3D } from "three";
import { worldPerPixel } from "./projection";

const at = new Vector3();
const parentScale = new Vector3();

/**
 * Scale `marker` so a child of radius 1 spans `pixels` pixels on screen,
 * seen by `camera` in a viewport `heightPx` pixels high, whatever scale its
 * parents carry (KOF-580). A marker at or behind a perspective camera keeps
 * its scale: the camera clips it at any size.
 */
export function fitToScreen(
  marker: Object3D,
  pixels: number,
  camera: Camera,
  heightPx: number,
): void {
  const parent = marker.parent;
  if (!parent) throw new Error("fitToScreen: the marker is not in the scene");
  marker.getWorldPosition(at);
  const unit = worldPerPixel(camera, at, heightPx);
  if (unit === null) return;
  parent.getWorldScale(parentScale);
  marker.scale
    .set(1 / parentScale.x, 1 / parentScale.y, 1 / parentScale.z)
    .multiplyScalar(pixels * unit);
  marker.updateMatrixWorld(true);
}
