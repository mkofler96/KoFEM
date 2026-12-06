// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the viewport draws of a Beam region before meshing (KOF-582): the axis
// the engine put through it (beam_region) and the outline of the section face
// the Rust section solve will mesh, traced on the geometry's display
// tessellation as the geometry view traces every face (cadFaceOutline).

import type { BeamRegionResult } from "../wasm/pkg/kofem_wasm.js";
import type { StepTessellation } from "../store/geometrySlice";
import { cadFaceOutline } from "./cadFaces";

type Vec3 = [number, number, number];

export type BeamRegion = Extract<BeamRegionResult, { recognised: true }>;

export interface BeamPreview {
  // From the start face's centroid to the end face's.
  axis: [Vec3, Vec3];
  // The section face's boundary, xyz xyz per segment.
  section: Float32Array;
}

export function beamPreview(
  region: BeamRegion,
  surface: StepTessellation,
): BeamPreview {
  const { faceIds } = surface;
  if (faceIds === undefined)
    throw new Error(
      `Cannot draw the section of beam body ${region.body}: the geometry's display tessellation has no face ids`,
    );
  const triangles: number[] = [];
  faceIds.forEach((face, t) => {
    if (face === region.sectionFace) triangles.push(t);
  });
  if (triangles.length === 0)
    throw new Error(
      `Cannot draw the section of beam body ${region.body}: its section face ${region.sectionFace} has no triangles in the geometry's display tessellation`,
    );
  return {
    axis: [[...region.start], [...region.end]],
    section: cadFaceOutline(
      { points: surface.points, triangles: surface.triangles, faceIds },
      triangles,
    ),
  };
}
