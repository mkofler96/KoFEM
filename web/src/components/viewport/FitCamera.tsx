// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import { useThree, type RootState } from "@react-three/fiber";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { useModelStore } from "../../store/modelStore";
import { fitViewOrientation, nodeFrame } from "../../lib/fitView";
import {
  fitDistance,
  placeCamera,
  projectionOf,
  shiftView,
  VIEW_FOV,
  type ProjectionCamera,
} from "../../lib/projection";
import {
  fitViewToPoints,
  forEachDrawnPoint,
  freeInsets,
} from "../../lib/viewFit";
import { viewCovers } from "./viewCovers";

export interface DrawnResult {
  displacements: ArrayLike<number>;
  // The factor the scene multiplies the displacements by.
  scale: number;
}

// Put the camera on `direction` from `center` at view distance `distance`,
// and orbit about `center`. The canvas renders on demand: a move that only
// changes near/far fires no controls change event, so it asks for the frame
// explicitly.
function frameAt(
  orbit: OrbitControlsImpl,
  state: RootState,
  center: THREE.Vector3,
  direction: THREE.Vector3,
  distance: number,
): void {
  const { camera, size, invalidate } = state;
  placeCamera(camera as ProjectionCamera, center, direction, distance, size);
  orbit.target.copy(center);
  orbit.update();
  invalidate();
}

// Fit view: what the scene draws, framed in the part of the view the colour
// bar, the gizmo and the Fit view button leave free, centred there
// (lib/viewFit, KOF-631). False when there is nothing to frame yet.
function fitView(
  orbit: OrbitControlsImpl,
  state: RootState,
  drawn: DrawnResult | null,
): boolean {
  const { nodes, stepSurface, showUndeformedOverlay, planeMesh } =
    useModelStore.getState();
  const input = {
    nodes,
    stepSurface,
    deformed: drawn && { ...drawn, showUndeformed: showUndeformedOverlay },
  };
  let empty = true;
  forEachDrawnPoint(input, () => {
    empty = false;
  });
  if (empty) return false;
  const { direction, up } = fitViewOrientation(planeMesh?.frame ?? null);
  // Upright, also after a drag turned the view upside down. The orbit
  // controls and OrbitPivot turn the view about this axis.
  state.camera.up.set(...up);
  const fit = fitViewToPoints((visit) => forEachDrawnPoint(input, visit), {
    direction,
    up,
    projection: projectionOf(state.camera),
    fovDegrees: VIEW_FOV,
    size: state.size,
    insets: freeInsets(state.size, viewCovers(state.gl.domElement)),
  });
  frameAt(
    orbit,
    state,
    new THREE.Vector3(...fit.target),
    new THREE.Vector3(...direction),
    fit.distance,
  );
  shiftView(state.camera as ProjectionCamera, state.size, fit.shift);
  state.invalidate();
  return true;
}

// Fit view frames what the scene draws (KOF-385), so MeshScene mounts it and
// passes the deformed result as drawn: null when no result is shown deformed.
export function FitCamera({ result }: { result: DrawnResult | null }) {
  const { controls, get } = useThree();
  const orbit = controls as unknown as OrbitControlsImpl | null;
  const fitViewTrigger = useModelStore((s) => s.fitViewTrigger);
  const frameNodeTrigger = useModelStore((s) => s.frameNodeTrigger);
  const solved = useModelStore((s) => s.result);
  // Read at fit time: a new result or scale does not refit by itself.
  const resultRef = useRef(result);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);

  // The trigger last fitted. Switching the projection (ProjectionSwitch)
  // mounts new controls; that keeps the view and must not fit it again.
  const fitted = useRef<number | null>(null);
  // The Show request last served. A request made before this camera mounted
  // was for the view it replaced, so it starts as served.
  const framed = useRef(useModelStore.getState().frameNodeTrigger);

  useEffect(() => {
    // Controls may not be registered yet on the initial mount — skip and wait
    // for the effect to re-fire once OrbitControls registers via makeDefault.
    if (!orbit || fitted.current === fitViewTrigger) return;
    if (fitView(orbit, get(), resultRef.current))
      fitted.current = fitViewTrigger;
  }, [fitViewTrigger, orbit, get]); // deps intentionally omit scene state — refit only on trigger

  // A new solve is drawn at its own scale, which can take the deformed shape
  // far past the undeformed one: the view is fitted to it once it is drawn
  // (KOF-631). A result already there when the view mounts keeps its view.
  const fittedResult = useRef(solved);
  useEffect(() => {
    if (!orbit || result === null || fittedResult.current === solved) return;
    fittedResult.current = solved;
    fitView(orbit, get(), result);
  }, [solved, result, orbit, get]);

  // Show keeps the direction the user looks from and moves in on the node.
  useEffect(() => {
    if (!orbit || framed.current === frameNodeTrigger) return;
    framed.current = frameNodeTrigger;
    const { nodes, stepSurface, showUndeformedOverlay, frameNodeId } =
      useModelStore.getState();
    const index = nodes.findIndex((n) => n.id === frameNodeId);
    if (index < 0)
      throw new Error(`Show: node ${frameNodeId} is not in the mesh`);
    const drawn = resultRef.current;
    const { center, radius } = nodeFrame(
      {
        nodes,
        stepSurface,
        deformed: drawn && { ...drawn, showUndeformed: showUndeformedOverlay },
      },
      index,
    );
    const state = get();
    const direction = state.camera.position
      .clone()
      .sub(orbit.target)
      .normalize();
    frameAt(
      orbit,
      state,
      new THREE.Vector3(...center),
      direction,
      fitDistance(radius, state.size),
    );
    // The node, on the camera axis, is drawn at the centre of the part of
    // the view the overlays leave free (KOF-631).
    const insets = freeInsets(state.size, viewCovers(state.gl.domElement));
    shiftView(state.camera as ProjectionCamera, state.size, [
      (insets.left - insets.right) / 2,
      (insets.top - insets.bottom) / 2,
    ]);
    state.invalidate();
  }, [frameNodeTrigger, orbit, get]);

  return null;
}
