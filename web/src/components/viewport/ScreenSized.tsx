// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Children drawn at radius 1 show `pixels` px on screen at every zoom (KOF-580).

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useThree } from "@react-three/fiber";
import { Mesh, Vector2, type Group } from "three";
import { fitToScreen } from "../../lib/screenSize";

type Vec3 = [number, number, number];

const drawSize = new Vector2();

export function ScreenSized({
  position,
  pixels,
  children,
}: {
  position?: Vec3;
  pixels: number;
  children: ReactNode;
}) {
  const group = useRef<Group>(null);
  const get = useThree((state) => state.get);
  useLayoutEffect(() => {
    const marker = group.current;
    if (!marker) return;
    const { camera, size } = get();
    fitToScreen(marker, pixels, camera, size.height);
    // Sized by the camera that draws it, so the report's figure camera gets
    // its own size; culling would test the previous one.
    marker.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      object.frustumCulled = false;
      object.onBeforeRender = (renderer, _scene, drawing) =>
        fitToScreen(marker, pixels, drawing, renderer.getSize(drawSize).y);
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
