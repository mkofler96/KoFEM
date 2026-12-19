// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D basis of a body (KOF-521): the engine's plane_basis meshes a planar
// face of the body, or its section by a cut plane (engine/cpp/plane_basis.h).

import type { KofemModule, PlaneBasisArrays } from "../wasm/pkg/kofem_wasm";
import type { Vec3 } from "./cadFaceProperties";
import type { MeshSizes } from "../store/geometrySlice";
import { tessellationBounds } from "./cadFaces";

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

/** Several bodies in one plane, meshed as one domain: all on a face basis
 *  (each its own face), or all on the same cut plane. */
export interface PlaneBasisBodiesRequest {
  bodies: { body: number; basis: PlaneBasis }[];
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

// How far a unit normal's component may be from ±1 and still lie along its
// axis: round-off of the frame, not a tilt.
const ALONG_AXIS = 1e-9;

/** The axis (0, 1 or 2 for x, y, z) a plane with unit `normal` lies across,
 *  or null for a plane tilted to every axis. */
export function axisAcross(normal: readonly number[]): 0 | 1 | 2 | null {
  const axis = normal.findIndex((c) => Math.abs(Math.abs(c) - 1) < ALONG_AXIS);
  return axis === 0 || axis === 1 || axis === 2 ? axis : null;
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
  /** [a, b] per mesh edge on a CAD edge of the domain: its boundary, and
   *  where two bodies meet. */
  edgeSegments: Int32Array;
  /** xyz per edgeSegments entry: the point of its CAD edge where a quadratic
   *  triangle puts the edge's midpoint, so it follows the curve (KOF-635). */
  edgeMidpoints: Float64Array;
  /** The 1-based body of each triangle. */
  triangleBodies: Int32Array;
  frame: PlaneFrame;
  /** The bodies' extent along the normal (mm) when each is a prism along it,
   *  all of one depth; null otherwise. */
  depth: number | null;
}

/** The sizes of the coarse section the basis prompt measures a body's basis
 *  on: an eighth of the body's diagonal, no minimum. The frame and the depth
 *  do not depend on the mesh. `bodyPoints` are the body's points of the
 *  display tessellation; throws when there are none. */
export function basisSectionSizes(bodyPoints: readonly Vec3[]): MeshSizes {
  const bounds = tessellationBounds([...bodyPoints]);
  if (bounds === null)
    throw new Error(
      "The body has no display tessellation to measure its 2D basis on",
    );
  const diagonal = Math.hypot(
    ...[0, 1, 2].map((k) => bounds.max[k] - bounds.min[k]),
  );
  return { max: diagonal / 8, min: 0, regions: {}, faces: {} };
}

/** Mesh the 2D domain `request.basis` gives body `request.body`. Throws the
 *  engine's error, naming the face or body, when there is no such domain. */
export function meshPlaneBasis(
  engine: Pick<KofemModule, "plane_basis">,
  request: PlaneBasisRequest,
): PlaneBasisMesh {
  return meshPlaneBasisBodies(engine, {
    bodies: [{ body: request.body, basis: request.basis }],
    mesh: request.mesh,
  });
}

/** Mesh the 2D domains of several bodies in one plane as one domain, so the
 *  triangles of bodies that touch share the nodes where they meet. Throws
 *  the engine's error, naming the face or body, when there is no such
 *  domain, or the bases mix faces and cut planes or lie in two planes. */
export function meshPlaneBasisBodies(
  engine: Pick<KofemModule, "plane_basis">,
  request: PlaneBasisBodiesRequest,
): PlaneBasisMesh {
  const [first] = request.bodies;
  if (first === undefined) throw new Error("plane_basis: no body to mesh");
  // A cut plane is one plane for all bodies; the engine checks they agree.
  const plane =
    first.basis.kind === "plane"
      ? { origin: first.basis.origin, normal: first.basis.normal }
      : {};
  const bodies = request.bodies.map(({ body, basis }) =>
    basis.kind === "face"
      ? { body, face: basis.face }
      : { body, origin: basis.origin, normal: basis.normal },
  );
  const raw = engine.plane_basis(
    JSON.stringify({ bodies, ...plane, ...request.mesh }),
  );
  return checkedPlaneBasis(raw);
}

function checkedPlaneBasis(raw: PlaneBasisArrays): PlaneBasisMesh {
  const nodes = raw.vertices.length / 3;
  if (!Number.isInteger(nodes) || raw.uv.length !== 2 * nodes)
    throw new Error(
      `plane_basis: ${raw.vertices.length} vertex coordinates and ${raw.uv.length} uv coordinates do not describe the same nodes`,
    );
  if (raw.triangleBodies.length * 3 !== raw.triangles.length)
    throw new Error(
      `plane_basis: ${raw.triangleBodies.length} triangle bodies for ${raw.triangles.length / 3} triangles`,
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
  if (
    raw.edgeSegments.length % 2 !== 0 ||
    raw.edgeMidpoints.length !== (3 * raw.edgeSegments.length) / 2
  )
    throw new Error(
      `plane_basis: ${raw.edgeSegments.length / 2} edge segments and ${raw.edgeMidpoints.length / 3} edge midpoints`,
    );
  for (let k = 0; k < raw.edgeSegments.length; k++)
    if (raw.edgeSegments[k] < 0 || raw.edgeSegments[k] >= nodes)
      throw new Error(
        `plane_basis: edge segment ${Math.floor(k / 2)} refers to node ${raw.edgeSegments[k]} of ${nodes}`,
      );
  return {
    vertices: raw.vertices,
    uv: raw.uv,
    triangles: raw.triangles,
    boundaryEdges: raw.boundaryEdges,
    edgeSegments: raw.edgeSegments,
    edgeMidpoints: raw.edgeMidpoints,
    triangleBodies: raw.triangleBodies,
    frame: {
      origin: [...raw.frame.origin],
      u: [...raw.frame.u],
      v: [...raw.frame.v],
      normal: [...raw.frame.normal],
    },
    depth: raw.depth,
  };
}
