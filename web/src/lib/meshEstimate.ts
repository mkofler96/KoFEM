// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// How many elements the Mesh settings ask for, before Netgen is asked for them
// (KOF-618): the number the Mesh panel shows, and the one above which it asks
// first. Around the Rust computation (crates/kofem-fem/src/mesh_estimate.rs,
// called as estimateMeshElements); the Rust module must be loaded first
// (loadFemModule). The geometry is the display tessellation's, body by body,
// because each body may have a size of its own.

import { estimateMeshElements } from "../wasm/fem/kofem_wasm.js";
import { parseStored } from "../i18n/numbers";
import { NETGEN_OPTIONS } from "./engineOptions";
import { isPlaneDiscretization } from "./planeModel";
import { parseElementSize, typedRegionSizes } from "./regions";
import { parseFaceSize } from "./faceSizes";
import {
  isCadBody,
  type FaceSize,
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

/**
 * The sizes as typed, or null while one of them is not a size: meshing
 * refuses those, and the Mesh button says why. The min size counts too: it
 * is what stops Netgen refining at short edges and small fillets.
 */
export function estimateSizes(
  maxElementSize: string,
  minElementSize: string,
  properties: Property[],
  faceSizes: FaceSize[],
): MeshSizes | null {
  const max = parseElementSize(maxElementSize);
  if (max === null) return null;
  const min = parseStored(minElementSize);
  if (!Number.isFinite(min) || min < 0 || min > max) return null;
  const regions: Record<number, number> = {};
  for (const { id, size } of typedRegionSizes(properties)) {
    if (size === null || size < min) return null;
    regions[id] = size;
  }
  const faces: Record<number, number> = {};
  for (const entry of faceSizes) {
    const size = parseFaceSize(entry.size);
    if (size === null || size < min) return null;
    for (const id of entry.faceIds) faces[id] = size;
  }
  return { max, min, regions, faces };
}

/** The tessellation as estimateMeshElements takes it, packed once per geometry. */
export interface PackedTessellation {
  points: Float64Array;
  triangles: Uint32Array;
  bodies: Uint32Array;
  // Empty when the tessellation has no face ids: then no face has a size.
  faces: Uint32Array;
}

// Each geometry's tessellation, packed once: the estimate client keeps its
// answers per packed tessellation (workers/estimateClient.ts).
const packed = new WeakMap<StepTessellation, PackedTessellation>();

/**
 * The tessellation packed for the estimate, or null for one saved without
 * body ids (StepTessellation.bodyIds): which triangles bound which body is
 * then not known, so neither is any body's size. The same surface gives the
 * same object.
 */
export function packTessellation(
  surface: StepTessellation,
): PackedTessellation | null {
  if (surface.bodyIds === undefined) return null;
  const known = packed.get(surface);
  if (known !== undefined) return known;
  const fresh = {
    points: Float64Array.from(surface.points.flat()),
    triangles: Uint32Array.from(surface.triangles.flat()),
    bodies: Uint32Array.from(surface.bodyIds),
    faces: Uint32Array.from(surface.faceIds ?? []),
  };
  packed.set(surface, fresh);
  return fresh;
}

// How estimateMeshElements takes a body's meshing.
const VOLUME = 0;
const SECTION = 1;
const CUT_PLANE = 0;

/**
 * Elements a mesh at `sizes` has, about: the suppressed bodies are left out,
 * a beam is meshed along its axis only, and a 2D body is the triangles of one
 * section, on its basis face or a cut plane.
 *
 * @throws a body the tessellation does not bound, or malformed sizes.
 */
export function estimateMesh(
  tessellation: PackedTessellation,
  properties: Property[],
  sizes: MeshSizes,
): number {
  const meshed = properties.filter(
    (p) => isCadBody(p) && !p.suppressed && p.discretization !== "beam",
  );
  const basisFace = (p: Property): number => {
    const basis = p.planeBasis?.basis;
    return basis?.kind === "face" ? basis.face : CUT_PLANE;
  };
  const sizeOf = (p: Property): number => {
    const own = sizes.regions[p.id];
    return own === undefined ? sizes.max : own;
  };
  const faces = Object.entries(sizes.faces);
  return estimateMeshElements(
    tessellation.points,
    tessellation.triangles,
    tessellation.bodies,
    tessellation.faces,
    Uint32Array.from(meshed, (p) => p.id),
    Float64Array.from(meshed, sizeOf),
    Uint8Array.from(meshed, (p) =>
      isPlaneDiscretization(p.discretization) ? SECTION : VOLUME,
    ),
    Uint32Array.from(meshed, (p) =>
      isPlaneDiscretization(p.discretization) ? basisFace(p) : CUT_PLANE,
    ),
    Uint32Array.from(faces, ([face]) => Number(face)),
    Float64Array.from(faces, ([, size]) => size),
    sizes.min,
    NETGEN_OPTIONS.grading,
    NETGEN_OPTIONS.elementsperedge,
    NETGEN_OPTIONS.elementspercurve,
    // Past the question's threshold the count need not be exact.
    LARGE_MESH_ELEMENTS,
  );
}

/** The estimate to two digits, as "12K" or "480M": it is no closer than that. */
export function formatEstimate(elements: number, intlTag: string): string {
  return new Intl.NumberFormat(intlTag, {
    notation: "compact",
    maximumSignificantDigits: 2,
  }).format(elements);
}
