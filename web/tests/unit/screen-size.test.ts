// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A point marker keeps its size on screen at every zoom (KOF-580), whatever
// scale the groups it sits in carry.

import { expect, test } from "bun:test";
import { Group, PerspectiveCamera, Vector3 } from "three";
import { worldPerPixel } from "../../src/lib/projection";
import { fitToScreen } from "../../src/lib/screenSize";

const HEIGHT = 600;

function camera(): PerspectiveCamera {
  const view = new PerspectiveCamera(45, 4 / 3, 0.1, 1000);
  view.position.set(0, 0, 50);
  view.lookAt(0, 0, 0);
  view.updateMatrixWorld();
  return view;
}

test("a marker under a scaled parent gets the world size of `pixels` pixels", () => {
  const parent = new Group();
  parent.scale.set(2, 0.5, 4);
  const marker = new Group();
  marker.position.set(1, 2, 3);
  parent.add(marker);
  parent.updateMatrixWorld(true);
  const view = camera();

  fitToScreen(marker, 5, view, HEIGHT);

  const unit = worldPerPixel(
    view,
    marker.getWorldPosition(new Vector3()),
    HEIGHT,
  );
  if (unit === null) throw new Error("the marker is behind the camera");
  const world = marker.getWorldScale(new Vector3());
  for (const axis of [world.x, world.y, world.z])
    expect(axis).toBeCloseTo(5 * unit, 9);
});

test("a marker behind the camera keeps its scale, and one outside a scene is refused", () => {
  const parent = new Group();
  const marker = new Group();
  marker.position.set(0, 0, 80);
  parent.add(marker);
  parent.updateMatrixWorld(true);

  fitToScreen(marker, 5, camera(), HEIGHT);
  expect(marker.scale.toArray()).toEqual([1, 1, 1]);
  expect(() => fitToScreen(new Group(), 5, camera(), HEIGHT)).toThrow(
    /not in the scene/,
  );
});
