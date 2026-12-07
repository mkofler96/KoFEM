// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A point marker that keeps its size on screen at every zoom (KOF-580). Its
// children are drawn in pixels: a sphere of radius 1 inside shows `pixels`
// pixels across its radius, wherever the camera is. A marker sized in model
// units instead covers the model when the view zooms in on it.
//
// The scale is set before every frame is drawn and when the marker mounts,
// so a pick never meets a marker at a size the user did not see. A marker at
// or behind a perspective camera is hidden: the camera draws nothing there.
// Parents carry no scale: the marker's world scale is its own.

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useFrame, useThree, type RootState } from "@react-three/fiber";
import { Vector3, type Group } from "three";
import { worldPerPixel } from "../../lib/projection";

type Vec3 = [number, number, number];

const at = new Vector3();

function fit(group: Group, pixels: number, state: RootState): void {
  group.getWorldPosition(at);
  const unit = worldPerPixel(state.camera, at, state.size.height);
  group.visible = unit !== null;
  if (unit === null) return;
  group.scale.setScalar(pixels * unit);
  group.updateMatrixWorld();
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
  useLayoutEffect(() => {
    if (group.current) fit(group.current, pixels, get());
  }, [pixels, position, get]);
  useFrame((state) => {
    if (group.current) fit(group.current, pixels, state);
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
