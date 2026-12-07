// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A point marker that keeps its size on screen at every zoom (KOF-580). Its
// children are drawn in pixels: a sphere of radius 1 inside shows `pixels`
// pixels across its radius, wherever the camera is. A marker sized in model
// units instead covers the model when the view zooms in on it.
//
// Each marker mesh sets the scale itself, just before it is drawn, from the
// camera that draws it: the viewport's, or the camera the report draws its
// isometric figure with. Frustum culling runs before that, on the previous
// scale, so the meshes are not culled; a marker at or behind a perspective
// camera is clipped by it, whatever its scale. The scale is also set when the
// marker mounts, so a pick never meets a marker at a size the user did not
// see. Parents carry no scale: the marker's world scale is its own.

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useThree } from "@react-three/fiber";
import { Mesh, Vector2, Vector3, type Camera, type Group } from "three";
import { worldPerPixel } from "../../lib/projection";

type Vec3 = [number, number, number];

const at = new Vector3();
const drawSize = new Vector2();

function fit(
  group: Group,
  pixels: number,
  camera: Camera,
  heightPx: number,
): void {
  group.getWorldPosition(at);
  const unit = worldPerPixel(camera, at, heightPx);
  if (unit === null) return;
  group.scale.setScalar(pixels * unit);
  group.updateMatrixWorld(true);
}

export function ScreenSized({
  position,
  pixels,
  children,
}: {
  position: Vec3;
  pixels: number;
  children: ReactNode;
}) {
  const group = useRef<Group>(null);
  const get = useThree((state) => state.get);
  // Every commit: the children may have been replaced.
  useLayoutEffect(() => {
    const marker = group.current;
    if (!marker) return;
    const { camera, size } = get();
    fit(marker, pixels, camera, size.height);
    marker.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.frustumCulled = false;
      object.onBeforeRender = (renderer, _scene, drawing) =>
        fit(marker, pixels, drawing, renderer.getSize(drawSize).y);
    });
  });
  return (
    <group
      ref={group}
      // skipcq: JS-0455 -- typed React Three Fiber property
      position={position}
    >
      {children}
    </group>
  );
}
