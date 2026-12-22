// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The STL of a 2D topology design (KOF-666): the surface the viewport draws,
// extruded through the thickness (plane strain: the depth) by the Rust module
// (crates/kofem-fem/src/planar_extrusion.rs) to the closed solid the design
// stands for, as a 3D design's export is. The Rust module must be loaded
// first (loadFemModule).

import { extrudePlanarSurface } from "../wasm/fem/kofem_wasm.js";
import { trianglesToStl, type DensitySurface } from "./densityField";
import type { PlaneFrame } from "./planeBasis";
import type { Vec3 } from "./cadFaceProperties";

// Where the solid lies, as offsets along the plane's normal from the plane.
export interface PlaneSlab {
  normal: Vec3;
  from: number;
  to: number;
}

// A 2D model meshed on a CAD face (`face`) stands for the body behind that
// face: the engine's frame normal is the face's outward normal, so the
// thickness runs against it and the export lines up with the part. One meshed
// on a cut plane (`plane`) is the plane stress mid-plane: the thickness is
// centred on it.
export function planeSlab(
  frame: PlaneFrame,
  basis: "face" | "plane",
  thickness: number,
): PlaneSlab {
  if (!(Number.isFinite(thickness) && thickness > 0))
    throw new Error(
      `2D design export: the thickness must be positive, got ${thickness}`,
    );
  return basis === "face"
    ? { normal: frame.normal, from: -thickness, to: 0 }
    : { normal: frame.normal, from: -thickness / 2, to: thickness / 2 };
}

// Binary STL of `surface` extruded across `slab`: closed and outward-wound.
export function planeDesignStl(
  surface: DensitySurface,
  slab: PlaneSlab,
  header: string,
): ArrayBuffer {
  const solid = extrudePlanarSurface(
    Float64Array.from(surface.positions),
    Float64Array.from(slab.normal),
    slab.from,
    slab.to,
  );
  return trianglesToStl(solid, header);
}
