// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// How many elements the Mesh settings ask for, before Netgen is asked for them
// (KOF-618): the number the Mesh panel shows, and the one above which it asks
// first. The geometry is the display tessellation's, body by body, because
// each body may have a size of its own.

import {
  estimateElementCount,
  measureTessellation,
  TRIANGLES_PER_AREA_CELL,
} from "./meshSizing";
import { isPlaneDiscretization } from "./planeModel";
import {
  bodyOfTriangle,
  isCadBody,
  type MeshSizes,
  type Property,
  type StepTessellation,
} from "../store/geometrySlice";

/**
 * Elements above which the Mesh button asks first. The engine is 32-bit
 * WebAssembly, so it has at most 4 GB (MAXIMUM_MEMORY in engine/CMakeLists.txt),
 * and meshing takes about 1 kB of it per tetrahedron: 1.3 GB for 1.5 million on
 * a 1000 × 100 × 100 mm beam and 1.4 GB for 1.4 million on the sample bracket,
 * each meshed at the size this estimate puts at 2 million. 4 GB is then about
 * 4 million, and half of that leaves room for an estimate that is too low.
 */
export const LARGE_MESH_ELEMENTS = 2_000_000;

interface BodyMeasure {
  // mm³ enclosed, and mm² of boundary in all and by CAD face.
  volume: number;
  area: number;
  faceAreas: Map<number, number>;
}

/** Volume and boundary of every body of the tessellation, by body id. */
export function measureBodies(
  surface: StepTessellation,
): Map<number, BodyMeasure> {
  const { points, triangles, faceIds } = surface;
  const byBody = new Map<number, number[]>();
  triangles.forEach((_, t) => {
    const body = bodyOfTriangle(surface, t);
    const own = byBody.get(body);
    if (own) own.push(t);
    else byBody.set(body, [t]);
  });
  const area = (t: number): number => {
    const [a, b, c] = triangles[t].map((corner) => points[corner]);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    return (
      Math.hypot(
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ) / 2
    );
  };
  return new Map(
    [...byBody].map(([body, own]) => {
      const measure = measureTessellation(
        points,
        own.map((t) => triangles[t]),
      );
      if (measure === null) throw new Error(`Body ${body} has no triangles`);
      const faceAreas = new Map<number, number>();
      // A face size is set on a face id, so without ids there are none.
      if (faceIds)
        for (const t of own)
          faceAreas.set(faceIds[t], (faceAreas.get(faceIds[t]) ?? 0) + area(t));
      return [body, { volume: measure.volume, area: measure.area, faceAreas }];
    }),
  );
}

/**
 * Elements a mesh at `sizes` has, about: the suppressed bodies are left out,
 * a beam is meshed along its axis only, and a 2D body is the triangles of one
 * section. That section's area is not known before it is cut, but at most half
 * the body's surface, which covers every section from both sides.
 */
export function estimateMesh(
  bodies: ReadonlyMap<number, BodyMeasure>,
  properties: Property[],
  sizes: MeshSizes,
): number {
  let elements = 0;
  for (const p of properties) {
    const body = bodies.get(p.id);
    if (
      body === undefined ||
      !isCadBody(p) ||
      p.suppressed ||
      p.discretization === "beam"
    )
      continue;
    const own = sizes.regions[p.id];
    const size = own === undefined ? sizes.max : own;
    if (isPlaneDiscretization(p.discretization)) {
      elements += (TRIANGLES_PER_AREA_CELL * (body.area / 2)) / size ** 2;
      continue;
    }
    elements += estimateElementCount(body, size);
    for (const [face, faceArea] of body.faceAreas) {
      const faceSize = sizes.faces[face];
      if (faceSize !== undefined && faceSize < size)
        elements +=
          TRIANGLES_PER_AREA_CELL *
          faceArea *
          (1 / faceSize ** 2 - 1 / size ** 2);
    }
  }
  return elements;
}

/** The estimate to two digits, as "12K" or "480M": it is no closer than that. */
export function formatEstimate(elements: number, intlTag: string): string {
  return new Intl.NumberFormat(intlTag, {
    notation: "compact",
    maximumSignificantDigits: 2,
  }).format(elements);
}
