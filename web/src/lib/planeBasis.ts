// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D basis of a body (KOF-521, part of KOF-408): the engine's plane_basis
// turns a planar CAD face of the body, or the body's section by a cut plane,
// into the 2D domain and meshes it with Netgen as triangles.
//
// What the rest of the 2D work reads from the result:
//   the solver (KOF-520)     `uv` and `triangles`: the mesh in the plane's own
//                            coordinates, triangles counter-clockwise, corner
//                            nodes only (the solver adds the quadratic nodes,
//                            as for solids); `frame` to place results in 3D;
//                            `depth` as the thickness to offer.
//   loads, supports (KOF-523) `boundaryEdges`: every boundary edge with the 3D
//                            CAD face it lies on, so a load or support picked
//                            on a face acts on that face's edges.

import type { KofemModule, PlaneBasisArrays } from "../wasm/pkg/kofem_wasm";
import type { Vec3 } from "./cadFaceProperties";

/** The plane the 2D elements live in: a planar CAD face of the body (1-based
 *  face id, as the tessellation reports it), or a cut plane through it, in the
 *  shape split_geometry takes. */
export type PlaneBasis =
  | { kind: "face"; face: number }
  | { kind: "plane"; origin: Vec3; normal: Vec3 };

/** The mesh options of generate_fem_mesh that size a 2D mesh. */
export interface PlaneBasisMeshOptions {
  max_element_size: number;
  min_element_size: number;
  grading: number;
  elementsperedge: number;
  elementspercurve: number;
  optsteps_2d: number;
  /** Entry k: the max element size (mm) of body k + 1. */
  solid_max_sizes?: number[];
  /** Local face refinements: a size on a side face refines the edges it
   *  meets the plane in, a size on the basis face the whole domain. */
  face_max_sizes?: { face: number; max_size: number }[];
}

export interface PlaneBasisRequest {
  /** 1-based body id. */
  body: number;
  basis: PlaneBasis;
  mesh: PlaneBasisMeshOptions;
}

/** The plane's frame: `origin` is the point of the plane closest to the model
 *  origin; u, v and normal are a right-handed orthonormal basis, `normal` the
 *  face's outward normal or the cut plane's normal as given. */
export interface PlaneFrame {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
}

export interface PlaneBasisMesh {
  /** xyz per node (mm). */
  vertices: Float64Array;
  /** (u, v) per node (mm): the node's coordinates in `frame`. */
  uv: Float64Array;
  /** Three 0-based nodes per triangle, counter-clockwise about the normal. */
  triangles: Int32Array;
  /** [a, b, face] per boundary edge, run with the domain on its left; `face`
   *  is the 1-based CAD face of the 3D body the edge lies on. */
  boundaryEdges: Int32Array;
  frame: PlaneFrame;
  /** The body's extent along the normal (mm) when it is a prism along it;
   *  null otherwise. */
  depth: number | null;
}

/** Mesh the 2D domain `request.basis` gives body `request.body`. Throws the
 *  engine's error, naming the face or body, when there is no such domain. */
export function meshPlaneBasis(
  engine: Pick<KofemModule, "plane_basis">,
  request: PlaneBasisRequest,
): PlaneBasisMesh {
  const basis =
    request.basis.kind === "face"
      ? { face: request.basis.face }
      : { origin: request.basis.origin, normal: request.basis.normal };
  const raw = engine.plane_basis(
    JSON.stringify({ body: request.body, ...basis, ...request.mesh }),
  );
  return checkedPlaneBasis(raw);
}

function checkedPlaneBasis(raw: PlaneBasisArrays): PlaneBasisMesh {
  const nodes = raw.vertices.length / 3;
  if (!Number.isInteger(nodes) || raw.uv.length !== 2 * nodes)
    throw new Error(
      `plane_basis: ${raw.vertices.length} vertex coordinates and ${raw.uv.length} uv coordinates do not describe the same nodes`,
    );
  if (raw.triangles.length % 3 !== 0 || raw.boundaryEdges.length % 3 !== 0)
    throw new Error(
      "plane_basis: triangles and boundaryEdges must hold three numbers each",
    );
  for (let k = 0; k < raw.triangles.length; k++)
    if (raw.triangles[k] < 0 || raw.triangles[k] >= nodes)
      throw new Error(
        `plane_basis: triangle ${Math.floor(k / 3)} refers to node ${raw.triangles[k]} of ${nodes}`,
      );
  return {
    vertices: raw.vertices,
    uv: raw.uv,
    triangles: raw.triangles,
    boundaryEdges: raw.boundaryEdges,
    frame: {
      origin: [...raw.frame.origin],
      u: [...raw.frame.u],
      v: [...raw.frame.v],
      normal: [...raw.frame.normal],
    },
    depth: raw.depth,
  };
}
