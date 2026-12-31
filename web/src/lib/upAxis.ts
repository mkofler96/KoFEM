// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which axis of the model points up on screen: y, unless the page around KoFEM
// builds its parts with z up and says so with `?embed&up=z`. Only the view
// follows it; coordinates, loads and results keep the part's own axes.

import { Vector3 } from "three";
import { hostUpAxis, type UpAxis } from "./embedded";

type Vec3 = [number, number, number];

/**
 * `point`, given with y up, where it is seen in the same place from the
 * isometric direction (1, 1, 1) with `up` up: turned about that direction, so
 * the axes keep their handedness.
 */
export function asSeen([x, y, z]: Readonly<Vec3>, up: UpAxis): Vec3 {
  return up === "z" ? [z, x, y] : [x, y, z];
}

export const UP_AXIS: UpAxis = hostUpAxis();

// The world's up direction: the view's vertical while it is upright.
// `camera.up` follows the view instead, and points down while it is upside
// down (lib/orbitPivot).
export const WORLD_UP: Readonly<Vector3> = new Vector3(
  ...asSeen([0, 1, 0], UP_AXIS),
);
