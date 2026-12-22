// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The STL of a 2D topology design (KOF-666): the surface the viewport draws,
// extruded through the thickness (plane strain: the depth) by the Rust module
// (crates/kofem-fem/src/planar_extrusion.rs) to the closed solid the design
// stands for, as a 3D design's export is. Each body is extruded to its own
// side of the plane. The Rust module must be loaded first (loadFemModule).

import { extrudePlanarSurface } from "../wasm/fem/kofem_wasm.js";
import {
  buildDensitySurface,
  buildSmoothDensitySurface,
  trianglesToStl,
} from "./densityField";
import { orderedDesignElements } from "./designElements";
import type { PlaneBasis, PlaneFrame } from "./planeBasis";
import type { CadFaceProperties, Vec3 } from "./cadFaceProperties";
import type { Element, Node, Property } from "../store/modelStore";

// Where a body's solid lies, as offsets along the frame's normal from the
// plane.
export interface PlaneSlab {
  normal: Vec3;
  from: number;
  to: number;
}

// How far from ±1 the cosine between a basis face's normal and the frame's
// may be: round-off, not a tilt (the engine refuses a face off the plane).
const PARALLEL = 1e-6;

// A body meshed on a CAD face stands for the body behind that face: the
// thickness runs against the face's outward normal, so the export lines up
// with the part, whichever way the face points along the frame. One meshed on
// a cut plane is the plane stress mid-plane: the thickness is centred on it.
export function bodySlab(
  frame: PlaneFrame,
  basis: PlaneBasis,
  thickness: number,
  cadFaces: readonly CadFaceProperties[],
): PlaneSlab {
  if (!(Number.isFinite(thickness) && thickness > 0))
    throw new Error(
      `2D design export: the thickness must be positive, got ${thickness}`,
    );
  const { normal } = frame;
  if (basis.kind === "plane")
    return { normal, from: -thickness / 2, to: thickness / 2 };
  const face = cadFaces[basis.face - 1];
  if (face === undefined || face.kind !== "plane")
    throw new Error(
      `2D design export: the basis face ${basis.face} is not a planar face of the geometry`,
    );
  const along =
    face.normal[0] * normal[0] +
    face.normal[1] * normal[1] +
    face.normal[2] * normal[2];
  if (Math.abs(Math.abs(along) - 1) > PARALLEL)
    throw new Error(
      `2D design export: the basis face ${basis.face} does not lie across the 2D plane's normal`,
    );
  return along > 0
    ? { normal, from: -thickness, to: 0 }
    : { normal, from: 0, to: thickness };
}

export interface PlaneDesign {
  nodes: Node[];
  elements: Element[];
  // One per design element (orderedDesignElements).
  density: Float64Array;
  threshold: number;
  // The nodal field of the smooth view, or null for the element view.
  field: Float64Array | null;
  frame: PlaneFrame;
  bodies: Property[];
  thickness: number;
  cadFaces: readonly CadFaceProperties[];
}

// Binary STL of the design's shape at its threshold, each body extruded
// across its own slab: closed and outward-wound. Null when nothing is kept.
export function planeDesignStl(
  design: PlaneDesign,
  header: string,
): ArrayBuffer | null {
  const { nodes, density, threshold, field, frame, thickness, cadFaces } =
    design;
  const ordered = orderedDesignElements(design.elements);
  if (density.length !== ordered.length)
    throw new Error(
      `2D design export: ${density.length} densities for ${ordered.length} design elements`,
    );
  const solids: Float64Array[] = [];
  for (const body of design.bodies) {
    const basis = body.planeBasis?.basis;
    if (basis === undefined)
      throw new Error(
        `2D design export: body ${body.id} has no basis to extrude from`,
      );
    const kept = ordered.flatMap((element, at) =>
      element.propertyId === body.id ? [at] : [],
    );
    const elements = kept.map((at) => ordered[at]);
    const surface = field
      ? buildSmoothDensitySurface(nodes, elements, field, threshold)
      : buildDensitySurface(
          nodes,
          elements,
          Float64Array.from(kept, (at) => density[at]),
          threshold,
        );
    if (!surface) continue;
    const slab = bodySlab(frame, basis, thickness, cadFaces);
    solids.push(
      extrudePlanarSurface(
        Float64Array.from(surface.positions),
        Float64Array.from(slab.normal),
        slab.from,
        slab.to,
      ),
    );
  }
  if (solids.length === 0) return null;
  const all = new Float64Array(solids.reduce((n, s) => n + s.length, 0));
  let offset = 0;
  for (const solid of solids) {
    all.set(solid, offset);
    offset += solid.length;
  }
  return trianglesToStl(all, header);
}
