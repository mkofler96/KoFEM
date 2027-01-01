// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useCallback, useLayoutEffect, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { Vector3 } from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { useModelStore } from "../../store/modelStore";
import {
  projectionOf,
  switchProjection,
  type ProjectionCamera,
} from "../../lib/projection";

// The viewport's orbit controls, and the camera in the store's projection
// (KOF-429), keeping the view (lib/projection).
//
// The new camera becomes the canvas's default camera, and drei's OrbitControls
// build new controls for it, aimed at the origin. They take the old target in
// their ref, which React sets while it commits them, before a frame can draw
// the camera turned towards the origin: an orthographic camera stands fifty
// view distances back, so that turn moved the model on screen by as far as
// the target lies off the origin.
export function ProjectionSwitch() {
  const projection = useModelStore((s) => s.projection);
  const camera = useThree((s) => s.camera) as ProjectionCamera;
  const controls = useThree(
    (s) => s.controls,
  ) as unknown as OrbitControlsImpl | null;
  const set = useThree((s) => s.set);
  const get = useThree((s) => s.get);
  const invalidate = useThree((s) => s.invalidate);
  const pendingTarget = useRef<Vector3 | null>(null);

  // A layout effect: React commits the render it asks for at once, with the
  // change of projection. One asked for by a passive effect comes later, and
  // the viewport could draw and report the old camera meanwhile (KOF-672).
  useLayoutEffect(() => {
    if (projectionOf(camera) === projection) return;
    // Before the controls mount, the camera looks at the origin.
    const target = controls ? controls.target.clone() : new Vector3();
    pendingTarget.current = target;
    set({
      camera: switchProjection(camera, target, projection, get().size),
    });
  }, [projection, camera, controls, set, get]);

  const adoptTarget = useCallback(
    (next: OrbitControlsImpl | null) => {
      const target = pendingTarget.current;
      if (!next || !target || next.object !== get().camera) return;
      pendingTarget.current = null;
      next.target.copy(target);
      next.update();
      invalidate();
    },
    [get, invalidate],
  );

  // Rotation is OrbitPivot's: about the point under the cursor.
  return (
    <OrbitControls
      ref={adoptTarget}
      makeDefault
      enableRotate={false}
      zoomToCursor
    />
  );
}
