// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Load, SurfaceLoad } from "../store/boundaryRebuild.js";
import type { BeamEndFace } from "./solve/beams.js";
import { intlTag, tr } from "../i18n/useLocale.js";
import { formatExact } from "../i18n/numbers.js";
import { boundaryChecksMessages } from "../i18n/messages/boundaryChecks.js";
import {
  momentOnFaces,
  shellEdgeDrillingMoments,
} from "../wasm/fem/kofem_wasm.js";

type ShellNodalLoad = {
  force: [number, number, number];
  moment: [number, number, number];
};

// Work-equivalent nodal loads of one surface load on a shell mesh. The shell
// solver takes only nodal loads, so the traction integral f_i = ∫ N_i·t dS the
// solid engine evaluates over boundary elements must be computed here, with
// the linear translation shape functions of the facet's corners: a uniform
// traction contributes t·A/3 to each node of a facet, and a uniform line load
// q·L/2 to each end of an edge. An edge of a shell facet also takes the
// drilling moments of the OPT membrane's boundary field (shellEdgeMoments):
// without them a free corner at the end of a loaded edge carries an
// unbalanced couple, which its facet's corner stresses show.
//   force on facets — uniform traction t = F/ΣA over the loaded region
//   force on edges  — uniform line load q = F/ΣL along the loaded edge
//   pressure        — -p·n̂·A/3 per facet node, n̂ the facet winding normal
//                     (a shell has no outward side; + pushes against n̂)
//   moment          — the linear traction that carries it, by the area (or
//                     length) each node carries, in Rust (distributeMoment)
// A one-node face is a beam's end face (KOF-550): its whole share goes to the
// end node, over the section's area A and along the beam's outward axis, so
// the end node carries the force the load card reports for the face.
// The area each face of a surface load stands for, per unit of its own
// (SurfaceLoad.areaScales), one entry per face. Without scales every face
// stands for its own area; only a curved CAD shell face's load has them.
export function faceAreaScales(sl: SurfaceLoad): number[] {
  if (!sl.areaScales) return sl.faces.map(() => 1);
  if (sl.areaScales.length !== sl.faces.length)
    throw new Error(
      `surface load: ${sl.areaScales.length} area scales for ${sl.faces.length} faces`,
    );
  return sl.areaScales;
}

// The shell facets of a model, as corner node ids: the facets an edge load
// can act through. Empty for a model without shells.
export type ShellFacets = readonly (readonly number[])[];

export function distributeSurfaceLoad(
  sl: SurfaceLoad,
  posOf: (nodeId: number) => [number, number, number],
  at: (nodeId: number) => ShellNodalLoad,
  shellFacets: ShellFacets,
  // The end face of the beam ending at a node; undefined where none does.
  // Omitted: the model has no beams.
  beamEndOf?: (nodeId: number) => BeamEndFace | undefined,
): void {
  if (sl.faces.length === 0)
    throw new Error("surface load: selection contains no faces or edges");
  const scales = faceAreaScales(sl);
  const scaleOf = new Map(sl.faces.map((f, i) => [f, scales[i]]));
  const endFaces = new Map<number[], BeamEndFace>();
  for (const f of sl.faces) {
    if (f.length !== 1) continue;
    const end = beamEndOf?.(f[0]);
    if (end === undefined)
      throw new Error(
        `surface load: a one-node face must be a beam end face, but node ${f[0]} is no beam end`,
      );
    endFaces.set(f, end);
  }
  const areaFaces = sl.faces.filter((f) => f.length === 3 || endFaces.has(f));
  const edges = sl.faces.filter((f) => f.length === 2);
  if (areaFaces.length + edges.length !== sl.faces.length)
    throw new Error(
      "surface load: a surface load carries a face that is neither a facet (3 nodes), an edge (2 nodes) nor a beam end (1 node)",
    );

  // Area-weighted winding normal: |areaNormal| = A, direction from winding;
  // on a beam end face, out of the beam.
  const areaNormal = (f: number[]): [number, number, number] => {
    const end = endFaces.get(f);
    if (end !== undefined) {
      const scale = (scaleOf.get(f) as number) * end.area;
      return [
        end.outward[0] * scale,
        end.outward[1] * scale,
        end.outward[2] * scale,
      ];
    }
    const [a, b, c] = [posOf(f[0]), posOf(f[1]), posOf(f[2])];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const scale = (scaleOf.get(f) as number) / 2;
    return [
      (ab[1] * ac[2] - ab[2] * ac[1]) * scale,
      (ab[2] * ac[0] - ab[0] * ac[2]) * scale,
      (ab[0] * ac[1] - ab[1] * ac[0]) * scale,
    ];
  };

  if (sl.type === "moment") {
    distributeMoment(sl, posOf, at);
    return;
  }

  if (sl.type === "pressure") {
    if (sl.pressure === undefined)
      throw new Error("surface load: pressure load carries no magnitude");
    if (edges.length > 0)
      throw new Error(
        "surface load: a pressure load needs facets — it cannot act on an edge",
      );
    for (const f of areaFaces) {
      const n = areaNormal(f);
      if (Math.hypot(...n) <= 0)
        throw new Error("surface load: pressure facet has zero area");
      for (const nodeId of f) {
        const acc = at(nodeId).force;
        for (let d = 0; d < 3; d++) acc[d] += (-sl.pressure * n[d]) / f.length;
      }
    }
    return;
  }

  if (!sl.force)
    throw new Error(`surface load: ${sl.type} load carries no force vector`);
  if (sl.type === "traction" && edges.length > 0)
    throw new Error(
      "surface load: a traction (per-area) load cannot act on an edge",
    );
  // A group's total force is shared over the whole selection (rebuildSurfaceLoads),
  // and there is no physical rule for splitting one total between an area and a
  // length — the facet share would be arbitrary. Say so instead of distributing
  // over the facets and dropping the edge without a word.
  if (areaFaces.length > 0 && edges.length > 0)
    throw new Error(
      "surface load: one load selects both faces and edges, and a single total force " +
        "has no meaningful split between a loaded area and a loaded edge — put the edge " +
        "selection in its own load group.",
    );

  if (areaFaces.length > 0) {
    const areas = areaFaces.map((f) => {
      const n = areaNormal(f);
      return Math.hypot(n[0], n[1], n[2]);
    });
    const totalArea = areas.reduce((s, a) => s + a, 0);
    if (totalArea <= 0)
      throw new Error("surface load: loaded facets have zero total area");
    for (let i = 0; i < areaFaces.length; i++) {
      // force: share of the TOTAL vector ∝ area; traction: t·A/3 directly
      // (all of it on a beam end's one node).
      const corners = areaFaces[i].length;
      const scale =
        sl.type === "force"
          ? areas[i] / (corners * totalArea)
          : areas[i] / corners;
      for (const nodeId of areaFaces[i]) {
        const acc = at(nodeId).force;
        for (let d = 0; d < 3; d++) acc[d] += sl.force[d] * scale;
      }
    }
  } else if (edges.length > 0) {
    const lengths = edges.map((e) => {
      const [a, b] = [posOf(e[0]), posOf(e[1])];
      return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    });
    const totalLength = lengths.reduce((s, l) => s + l, 0);
    if (totalLength <= 0)
      throw new Error("surface load: loaded edges have zero total length");
    for (let i = 0; i < edges.length; i++) {
      const scale = lengths[i] / (2 * totalLength);
      for (const nodeId of edges[i]) {
        const acc = at(nodeId).force;
        for (let d = 0; d < 3; d++) acc[d] += sl.force[d] * scale;
      }
    }
    const { force } = sl;
    const lineLoad: [number, number, number] = [
      force[0] / totalLength,
      force[1] / totalLength,
      force[2] / totalLength,
    ];
    shellEdgeMoments(edges, lineLoad, shellFacets, posOf, at);
  }
}

// The nodal loads of a moment over facets, edges or a beam's end node,
// computed by the Rust module (crates/kofem-fem/src/moment_load.rs): forces
// by the area or length each node carries, and on a line along part of the
// moment, or on a lone node, moments on the nodes' rotations.
function distributeMoment(
  sl: SurfaceLoad,
  posOf: (nodeId: number) => [number, number, number],
  at: (nodeId: number) => ShellNodalLoad,
): void {
  if (sl.moment === undefined)
    throw new Error("surface load: moment load carries no moment vector");
  const ids: number[] = [];
  const slot = new Map<number, number>();
  const index = (nodeId: number): number => {
    let found = slot.get(nodeId);
    if (found === undefined) {
      found = ids.length;
      slot.set(nodeId, found);
      ids.push(nodeId);
    }
    return found;
  };
  const faceNodes = Uint32Array.from(sl.faces.flat().map(index));
  const points = Float64Array.from(ids.flatMap(posOf));
  const flat = momentOnFaces(
    points,
    Uint32Array.from(sl.faces.map((face) => face.length)),
    faceNodes,
    Float64Array.from(sl.moment),
  );
  for (let at7 = 0; at7 < flat.length; at7 += 7) {
    const load = at(ids[flat[at7]]);
    for (let d = 0; d < 3; d++) {
      load.force[d] += flat[at7 + 1 + d];
      load.moment[d] += flat[at7 + 4 + d];
    }
  }
}

// The drilling moments of a uniform line load on the edges a shell facet
// holds (crates/kofem-fem/src/shell/edge_load.rs), added to their nodes. An
// edge no shell facet holds is an edge of a solid, whose nodes have no
// rotation for a moment to act on: it takes the end forces alone.
function shellEdgeMoments(
  edges: number[][],
  lineLoad: [number, number, number],
  shellFacets: ShellFacets,
  posOf: (nodeId: number) => [number, number, number],
  at: (nodeId: number) => ShellNodalLoad,
): void {
  const key = (first: number, second: number) =>
    first < second ? `${first},${second}` : `${second},${first}`;
  const facetEdges = new Set<string>();
  for (const facet of shellFacets)
    for (let k = 0; k < 3; k++)
      facetEdges.add(key(facet[k], facet[(k + 1) % 3]));
  const shellEdges = edges.filter(([first, second]) =>
    facetEdges.has(key(first, second)),
  );
  if (shellEdges.length === 0) return;
  const indexOf = new Map<number, number>();
  const ids: number[] = [];
  const index = (nodeId: number): number => {
    const known = indexOf.get(nodeId);
    if (known !== undefined) return known;
    indexOf.set(nodeId, ids.length);
    ids.push(nodeId);
    return ids.length - 1;
  };
  const triangles = Uint32Array.from(
    shellFacets.flatMap((facet) => facet.map(index)),
  );
  const edgeIndices = Uint32Array.from(
    shellEdges.flatMap((edge) => edge.map(index)),
  );
  const points = Float64Array.from(ids.flatMap((nodeId) => posOf(nodeId)));
  const moments = shellEdgeDrillingMoments(
    points,
    triangles,
    edgeIndices,
    Float64Array.from(shellEdges.flatMap(() => lineLoad)),
  );
  for (const nodeId of new Set(shellEdges.flat())) {
    const slot = index(nodeId);
    const acc = at(nodeId).moment;
    for (let d = 0; d < 3; d++) acc[d] += moments[3 * slot + d];
  }
}

// Nodal loads for the surface load: direct loads (DOFs 3–5 are true nodal
// moments, on a picked point or a reference point) merged with the
// work-equivalent distribution of every surface load, a face moment's
// included.
export function shellPointLoads(
  loads: Load[],
  surfaceLoads: SurfaceLoad[] | undefined,
  posOf: (nodeId: number) => [number, number, number],
  vid: (nodeId: number, context: string) => number,
  shellFacets: ShellFacets,
) {
  const acc = new Map<number, ShellNodalLoad>();
  const atVertex = (vertex: number): ShellNodalLoad => {
    let entry = acc.get(vertex);
    if (!entry) {
      entry = { force: [0, 0, 0], moment: [0, 0, 0] };
      acc.set(vertex, entry);
    }
    return entry;
  };
  for (const load of loads) {
    if (load.dof < 0 || load.dof > 5)
      throw new Error(
        `surface load: load on node ${load.nodeId} names DOF ${load.dof} — valid shell DOFs are 0..5`,
      );
    const entry = atVertex(vid(load.nodeId, "load"));
    if (load.dof <= 2) entry.force[load.dof] += load.value;
    else entry.moment[load.dof - 3] += load.value;
  }
  const atNode = (nodeId: number): ShellNodalLoad =>
    atVertex(vid(nodeId, "surface load face"));
  for (const sl of surfaceLoads ?? [])
    distributeSurfaceLoad(sl, posOf, atNode, shellFacets);

  return [...acc.entries()].map(([vertex, { force, moment }]) => ({
    vertex,
    ...(force.some((v) => v !== 0) ? { force } : {}),
    ...(moment.some((v) => v !== 0) ? { moment } : {}),
  }));
}

// Point + surface loads → equivalent nodal forces on the pool.
//
// A moment (DOF 3..5) is applied directly where the node has rotational DOFs to
// receive it: a shell node, or a coupling REFERENCE POINT. At a reference point
// that is the couple a surface-to-point coupling exists to carry: the point
// takes M, and the coupling spreads it over the gripped surface as the
// statically equivalent traction. A moment on a face reaches here as a surface
// load (distributeMoment); a nodal moment on a node without
// rotations (a solid node) has nowhere to act, so it is refused rather than
// dropped (KOF-411), as the solid path refuses it (groupPointLoads).
export function coupledLoads(
  loads: Load[],
  surfaceLoads: SurfaceLoad[] | undefined,
  poolOf: (nodeId: number) => number,
  hasRotations: (poolIndex: number) => boolean,
  posOf: (nodeId: number) => [number, number, number],
  shellFacets: ShellFacets,
  // The end face of the beam ending at a node (see distributeSurfaceLoad).
  beamEndOf?: (nodeId: number) => BeamEndFace | undefined,
): { load_dofs: number[]; load_vals: number[] } {
  const load_dofs: number[] = [];
  const load_vals: number[] = [];
  for (const l of loads) {
    const pi = poolOf(l.nodeId);
    if (l.dof > 2 && !hasRotations(pi)) {
      if (l.value !== 0)
        throw new Error(
          tr(boundaryChecksMessages).momentOnSolidNode(
            l.nodeId,
            l.dof,
            formatExact(l.value, intlTag()),
          ),
        );
      continue;
    }
    load_dofs.push(6 * pi + l.dof);
    load_vals.push(l.value);
  }
  const surfaceForces = new Map<number, ShellNodalLoad>();
  const atNode = (nodeId: number): ShellNodalLoad => {
    const pi = poolOf(nodeId);
    let entry = surfaceForces.get(pi);
    if (!entry) {
      entry = { force: [0, 0, 0], moment: [0, 0, 0] };
      surfaceForces.set(pi, entry);
    }
    return entry;
  };
  for (const sl of surfaceLoads ?? [])
    distributeSurfaceLoad(sl, posOf, atNode, shellFacets, beamEndOf);
  for (const [pi, { force, moment }] of surfaceForces) {
    for (let d = 0; d < 3; d++) {
      if (force[d] !== 0) {
        load_dofs.push(6 * pi + d);
        load_vals.push(force[d]);
      }
    }
    if (!moment.some((value) => value !== 0)) continue;
    // A surface load gives a node a moment only on a shell edge (a line load's
    // drilling moment, or a twist about the edge) or a beam end, and those
    // nodes carry rotations.
    if (!hasRotations(pi))
      throw new Error(
        `surface load: pool node ${pi} takes a moment from a surface load but has no rotational DOF`,
      );
    for (let d = 0; d < 3; d++) {
      if (moment[d] !== 0) {
        load_dofs.push(6 * pi + 3 + d);
        load_vals.push(moment[d]);
      }
    }
  }
  return { load_dofs, load_vals };
}
