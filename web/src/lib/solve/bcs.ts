// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Boundary-condition and load grouping shared by the solve paths. The solid
// path's grouping (groupDirichlet / groupPointLoads) lives in solveMeshPacking;
// this module holds the shell (6-DOF per vertex) and coupled (6·pool+dof) forms,
// and the conversions between them, so every path applies one rule for what a
// fixed, a prescribed and a loaded DOF mean.

import type {
  Constraint,
  Element,
  Load,
  Node,
  SurfaceLoad,
} from "../../workers/solverTypes.js";
import type { VertexIndexer } from "../solveMeshPacking.js";
import {
  coupledLoads as packCoupledLoads,
  type ShellFacets,
} from "../solveLoads.js";
import { prescribedValueOf } from "./messageDefaults.js";
import type { BeamEndFace } from "./beams.js";

// The shell solve's essential BCs. `fixed_*` always mean u = 0; a driven DOF is
// a `prescribed_dofs` entry (inhomogeneous essential BC, KOF-210).
export interface ShellDirichlet {
  fixed_vertices: number[];
  fixed_dofs: { vertex: number; dofs: number[] }[];
  prescribed_dofs: { vertex: number; dof: number; value: number }[];
}

// The coupled solve's essential BCs, as flat DOF indices 6·pool+dof.
export interface CoupledDirichlet {
  fixed_dofs: number[];
  prescribed_dofs: number[];
  prescribed_vals: number[];
}

// Look up a vertex's DOF set, creating an empty one on first use.
export function getOrInitDofs(
  map: Map<number, Set<number>>,
  key: number,
): Set<number> {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  return set;
}

// A vertex with all six DOFs fixed becomes a fixed_vertices entry, anything
// partial a fixed_dofs entry (DOFs sorted ascending), in first-seen order.
function splitFixedVertices(
  dofsByVertex: Map<number, Set<number>>,
): Pick<ShellDirichlet, "fixed_vertices" | "fixed_dofs"> {
  const fixed_vertices: number[] = [];
  const fixed_dofs: { vertex: number; dofs: number[] }[] = [];
  for (const [vertex, dofSet] of dofsByVertex) {
    if (dofSet.size === 6) fixed_vertices.push(vertex);
    else fixed_dofs.push({ vertex, dofs: [...dofSet].sort((a, b) => a - b) });
  }
  return { fixed_vertices, fixed_dofs };
}

// Essential BCs for the shell solve. Shell nodes carry six DOFs
// (u,v,w,θx,θy,θz), so rotational constraints are honoured — unlike the solid
// path, which drops them as stiffness-free. A node with all six DOFs fixed
// becomes a fixed_vertices entry, anything partial a fixed_dofs entry.
//
// A non-zero prescribed displacement (or rotation) is split off into
// prescribed_dofs exactly as groupDirichlet does for the solid path: the
// fixed_* sets always mean u = 0, so folding a driven DOF into them would pin
// away the value the user asked for (KOF-210).
export function shellDirichlet(
  constraints: Constraint[],
  vid: VertexIndexer,
): ShellDirichlet {
  const dofsByVertex = new Map<number, Set<number>>();
  const prescribed_dofs: ShellDirichlet["prescribed_dofs"] = [];
  for (const c of constraints) {
    if (c.dof < 0 || c.dof > 5)
      throw new Error(
        `shell solve: constraint on node ${c.nodeId} names DOF ${c.dof} — valid shell DOFs are 0..5`,
      );
    const vertex = vid(c.nodeId, "constraint");
    const value = prescribedValueOf(c);
    if (value !== 0) {
      prescribed_dofs.push({ vertex, dof: c.dof, value });
      continue;
    }
    getOrInitDofs(dofsByVertex, vertex).add(c.dof);
  }
  return { ...splitFixedVertices(dofsByVertex), prescribed_dofs };
}

// A DOF fixed to zero by one BC group and driven to a value by another is a
// contradiction the solve must not resolve by picking a winner (KOF-218).
function fixedAndPrescribedError(nodeId: number, dof: number, value: number) {
  return new Error(
    `Node ${nodeId} (DOF ${dof}) is fixed to 0 and also prescribed to ${value} — a DOF ` +
      "cannot be held at two displacements at once. Remove the node from one of the " +
      "boundary conditions.",
  );
}

// Essential BCs for the coupled solve: a translation constraint maps to its
// pool node, and a shelled node clamped in all three translations is also
// clamped in rotation. `isShell` reports whether a pool node carries shell
// (6-DOF) stiffness — the auto-shell and mixed paths supply it differently, but
// the rule is the same.
//
// `ownsRotations` marks the pool nodes whose rotations are DOFs of their own: a
// coupling's REFERENCE POINT (shell_core gives a coupling reference its
// rotations) and a beam node. An Rx/Ry/Rz constraint on one is a genuine
// rotational restraint and is passed through instead of dropped — clamping a
// kinematic reference point is how a bolted connection is stated, and a clamp
// on a beam end face arrives with its rotations (withBeamEndClamps).
// Everywhere else a rotational constraint is still dropped: the shell nodes
// take their rotational clamp from the all-three-translations rule below, and
// a solid node has no rotational DOF to restrain.
//
// A non-zero prescribed value leaves through
// `prescribed_dofs`/`prescribed_vals` (the coupled solve's inhomogeneous
// essential BCs), never through fixed_dofs, which always mean u = 0 (KOF-210).
// A driven node is NOT given the all-translations-clamped rotational treatment:
// a face pulled to a displacement is not thereby built in, and clamping its
// rotations would over-stiffen it.
export function coupledFixedDofs(
  constraints: Constraint[],
  poolOf: (nodeId: number) => number,
  isShell: (poolIndex: number) => boolean,
  ownsRotations: (poolIndex: number) => boolean,
): CoupledDirichlet {
  const fixedByPool = new Map<number, Set<number>>();
  const drivenPools = new Set<number>();
  const prescribed = new Map<number, number>();
  for (const c of constraints) {
    const pi = poolOf(c.nodeId);
    const value = prescribedValueOf(c);
    if (c.dof > 2 && !ownsRotations(pi)) {
      // A rotational CLAMP is dropped here by design (see above), but a driven
      // rotation has no such substitute — dropping it is the silent pin-to-zero
      // this path was fixed for (KOF-210). Say so instead.
      if (value !== 0)
        throw new Error(
          `Node ${c.nodeId} prescribes a rotation (DOF ${c.dof} = ${value}), which this ` +
            "model has nowhere to apply: only a coupling reference point carries a " +
            "drivable rotational DOF here. Prescribe the translations instead, or " +
            "declare the node as a coupling reference point.",
        );
      continue;
    }
    if (value !== 0) {
      const dof = 6 * pi + c.dof;
      const seen = prescribed.get(dof);
      if (seen !== undefined && seen !== value)
        throw new Error(
          `Node ${c.nodeId} (DOF ${c.dof}) is prescribed to two different displacements, ` +
            `${seen} and ${value} — a DOF cannot be driven to both. Remove or merge one ` +
            "of the boundary conditions.",
        );
      if (fixedByPool.get(pi)?.has(c.dof))
        throw fixedAndPrescribedError(c.nodeId, c.dof, value);
      prescribed.set(dof, value);
      drivenPools.add(pi);
      continue;
    }
    const dofs = getOrInitDofs(fixedByPool, pi);
    const driven = prescribed.get(6 * pi + c.dof);
    if (driven !== undefined)
      throw fixedAndPrescribedError(c.nodeId, c.dof, driven);
    dofs.add(c.dof);
  }
  const fixed_dofs: number[] = [];
  for (const [pi, dofs] of fixedByPool) {
    for (const d of dofs) fixed_dofs.push(6 * pi + d);
    // A shell node clamped in all three translations is clamped, not hinged.
    // A reference point is NOT given that treatment: its rotations are the DOFs
    // the coupled surface's rigid-body motion rides on, so fixing them because
    // the translations were fixed would silently turn a pinned point into a
    // built-in one. Check Rx/Ry/Rz to clamp a reference point.
    if (
      isShell(pi) &&
      !ownsRotations(pi) &&
      !drivenPools.has(pi) &&
      dofs.has(0) &&
      dofs.has(1) &&
      dofs.has(2)
    )
      for (const d of [3, 4, 5]) fixed_dofs.push(6 * pi + d);
  }
  const prescribed_dofs: number[] = [];
  const prescribed_vals: number[] = [];
  for (const [dof, value] of prescribed) {
    prescribed_dofs.push(dof);
    prescribed_vals.push(value);
  }
  return { fixed_dofs, prescribed_dofs, prescribed_vals };
}

// Point + surface loads as 6·pool+dof nodal forces, with surface-load faces
// positioned from the store nodes. `hasRotations` marks the pool nodes that
// take a nodal moment: shell and beam nodes and coupling reference points.
// `shellFacets` are the store's shell facets, which an edge load acts
// through; `beamEndOf` gives the end face of a beam ending at a node, for a
// load on it.
export function coupledLoads(
  loads: Load[],
  surfaceLoads: SurfaceLoad[] | undefined,
  poolOf: (nodeId: number) => number,
  hasRotations: (poolIndex: number) => boolean,
  nodes: Node[],
  vid: VertexIndexer,
  shellFacets: ShellFacets,
  beamEndOf?: (nodeId: number) => BeamEndFace | undefined,
): { load_dofs: number[]; load_vals: number[] } {
  return packCoupledLoads(
    loads,
    surfaceLoads,
    poolOf,
    hasRotations,
    (nodeId) => {
      const node = nodes[vid(nodeId, "surface load face")];
      return [node.x, node.y, node.z];
    },
    shellFacets,
    beamEndOf,
  );
}

// Surface loads with every face of a solid (CTETRA) element wound outward, for
// the coupled path, whose nodal-load packing (distributeSurfaceLoad) reads a
// pressure's direction from the face winding. A store face carries the winding
// of its tet's local face list, which points inward on some faces, so a
// pressure there would pull instead of push. The solid solvers find the
// outward side themselves; a shell facet (CTRIA3) has no outward side and
// keeps its winding, as do faces of no tet (edges, stale selections).
export function solidFacesOutward(
  surfaceLoads: SurfaceLoad[] | undefined,
  elements: Element[],
  nodes: Node[],
  vid: VertexIndexer,
): SurfaceLoad[] | undefined {
  if (!surfaceLoads || surfaceLoads.length === 0) return surfaceLoads;
  const key = (ids: number[]) => [...ids].sort((a, b) => a - b).join(",");
  // The fourth node of the tet owning each tet face (a boundary face has one).
  const opposite = new Map<string, number>();
  for (const element of elements) {
    if (element.type !== "CTETRA") continue;
    element.nodeIds.forEach((nodeId, corner) =>
      opposite.set(
        key(element.nodeIds.filter((_, other) => other !== corner)),
        nodeId,
      ),
    );
  }
  // A shell facet lying on a solid face keeps the shell's meaning.
  for (const element of elements)
    if (element.type === "CTRIA3") opposite.delete(key(element.nodeIds));
  const at = (nodeId: number): [number, number, number] => {
    const node = nodes[vid(nodeId, "surface load face")];
    return [node.x, node.y, node.z];
  };
  const outward = (face: number[]): number[] => {
    if (face.length !== 3) return face;
    const apex = opposite.get(key(face));
    if (apex === undefined) return face;
    // The face's winding normal (b − a) × (c − a) against the direction to
    // the tet's fourth corner: positive means the winding points inward.
    const [a, b, c] = face.map(at);
    const top = at(apex);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const ad = [top[0] - a[0], top[1] - a[1], top[2] - a[2]];
    const towardApex =
      (ab[1] * ac[2] - ab[2] * ac[1]) * ad[0] +
      (ab[2] * ac[0] - ab[0] * ac[2]) * ad[1] +
      (ab[0] * ac[1] - ab[1] * ac[0]) * ad[2];
    return towardApex > 0 ? [face[0], face[2], face[1]] : face;
  };
  return surfaceLoads.map((surfaceLoad) => ({
    ...surfaceLoad,
    faces: surfaceLoad.faces.map(outward),
  }));
}

// Fold coupled-form (6·vertex+dof) essential BCs into the shell solve's form: a
// vertex with all six DOFs fixed → fixed_vertices, partial → fixed_dofs, and
// driven DOFs kept separate as prescribed_dofs (KOF-210).
export function coupledToShellDirichlet(
  flat: CoupledDirichlet,
): ShellDirichlet {
  const dofsByVertex = new Map<number, Set<number>>();
  for (const d of flat.fixed_dofs)
    getOrInitDofs(dofsByVertex, Math.floor(d / 6)).add(d % 6);
  return {
    ...splitFixedVertices(dofsByVertex),
    prescribed_dofs: flat.prescribed_dofs.map((d, k) => ({
      vertex: Math.floor(d / 6),
      dof: d % 6,
      value: flat.prescribed_vals[k],
    })),
  };
}

// Fold coupled-form (6·vertex+dof) loads into the shell solve's point_loads:
// the three force components per vertex, summed, and the three moment
// components where there are any — every shell vertex carries rotations, so a
// nodal moment is applied, not dropped (KOF-411).
export function coupledToShellPointLoads(
  load_dofs: number[],
  load_vals: number[],
): {
  vertex: number;
  force: [number, number, number];
  moment?: [number, number, number];
}[] {
  const byVertex = new Map<
    number,
    { force: [number, number, number]; moment: [number, number, number] }
  >();
  for (let k = 0; k < load_dofs.length; k++) {
    const vertex = Math.floor(load_dofs[k] / 6);
    const comp = load_dofs[k] % 6;
    let acc = byVertex.get(vertex);
    if (!acc) {
      acc = { force: [0, 0, 0], moment: [0, 0, 0] };
      byVertex.set(vertex, acc);
    }
    if (comp <= 2) acc.force[comp] += load_vals[k];
    else acc.moment[comp - 3] += load_vals[k];
  }
  return [...byVertex.entries()].map(([vertex, { force, moment }]) => ({
    vertex,
    force,
    ...(moment.some((value) => value !== 0) ? { moment } : {}),
  }));
}

// Surface-load faces are node-id lists from the store; remap each to the
// solve's vertex indices so the solid solve's boundary-face matcher finds them.
export function surfaceLoadsToVertices(
  surfaceLoads: SurfaceLoad[] | undefined,
  vid: VertexIndexer,
): SurfaceLoad[] {
  return (surfaceLoads ?? []).map((sl) => ({
    ...sl,
    faces: sl.faces.map((face) =>
      face.map((nodeId) => vid(nodeId, "surface load face")),
    ),
  }));
}
