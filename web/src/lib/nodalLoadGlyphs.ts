// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The load each node carries, for the per-node load glyphs
// (loadDisplay === "nodal"). Derived from the same selections the solver
// builds (rebuildSurfaceLoads), so the arrows show where the solver applies the
// load.

import { faceAreaScales } from "./solveLoads";
import type { MidSurfaceLinks } from "./cadShell";
import type { Element, Node } from "../store/geometrySlice";
import type { CouplingGroup } from "../store/couplingSlice";
import { referencePointIds } from "./coupling";
import {
  loadComponents,
  loadKind,
  type NamedLoadGroup,
} from "../store/boundaryGroups";
import {
  HEX_FACE_INDICES,
  TET_FACE_INDICES,
  faceKey,
  isNodalFace,
  rebuildLoads,
  rebuildSurfaceLoads,
  solidSurfaceFaceKeys,
} from "../store/boundaryRebuild";

type Vec3 = [number, number, number];

// Load direction (unit) and magnitude (N) carried by one node.
export interface NodalLoadVector {
  dir: Vec3;
  mag: number;
}

export interface NodalLoadInput {
  loadGroups: readonly NamedLoadGroup[];
  nodes: readonly Node[];
  // The elements on screen; loads on hidden bodies get no glyphs.
  elements: readonly Element[];
  couplingGroups: readonly CouplingGroup[];
  // A CAD mid-surface's links: a load on a shell's bottom face points the
  // other way (rebuildSurfaceLoads). Absent without a CAD mid-surface.
  midSurfaceLinks?: MidSurfaceLinks | null;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scaled = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

// Area-weighted normal of a triangle or quad (via its diagonals): length = area,
// direction from the corner order.
function areaNormal(c: readonly Vec3[]): Vec3 {
  const n =
    c.length === 3
      ? cross(sub(c[1], c[0]), sub(c[2], c[0]))
      : cross(sub(c[2], c[0]), sub(c[3], c[1]));
  return [n[0] / 2, n[1] / 2, n[2] / 2];
}

// The faces a load can act on, by vertex-set key: a solid's boundary faces
// (owned by one element, less a hex/tet interface) and every shell facet.
interface MeshSurface {
  solid: ReadonlySet<string>;
  shell: ReadonlySet<string>;
  // The one element that owns each face of a solid and each edge of a 2D
  // section, for the side its outward normal points to.
  owners: ReadonlyMap<string, Element>;
  // The boundary edges of a 2D section, as node ids.
  planeEdges: readonly number[][];
  // A beam's end node: its neighbour along the beam, for the outward axis.
  beamEnds: ReadonlyMap<number, number>;
  // Nodes of the elements on screen, and the couplings' reference points.
  visibleNodes: ReadonlySet<number>;
  refPoints: ReadonlySet<number>;
}

const PLANE_EDGE_INDICES = [
  [0, 1],
  [1, 2],
  [2, 0],
];

function meshSurface(
  elements: readonly Element[],
  couplingGroups: readonly CouplingGroup[],
): MeshSurface {
  const shell = new Set<string>();
  const visibleNodes = new Set<number>();
  const owners = new Map<string, Element | null>();
  const planeEdges = new Map<string, number[]>();
  const own = (key: string, element: Element) =>
    owners.set(key, owners.has(key) ? null : element);
  for (const el of elements) {
    for (const id of el.nodeIds) visibleNodes.add(id);
    if (el.type === "CTRIA3") shell.add(faceKey(el.nodeIds));
    const local =
      el.type === "CTETRA"
        ? TET_FACE_INDICES
        : el.type === "CHEXA"
          ? HEX_FACE_INDICES
          : el.type === "CPLANE3"
            ? PLANE_EDGE_INDICES
            : [];
    for (const corners of local) {
      const ids = corners.map((corner) => el.nodeIds[corner]);
      own(faceKey(ids), el);
      if (el.type === "CPLANE3") planeEdges.set(faceKey(ids), ids);
    }
  }
  const beamUses = new Map<number, number[]>();
  for (const el of elements)
    if (el.type === "CBEAM")
      for (const id of el.nodeIds)
        beamUses.set(id, [
          ...(beamUses.get(id) ?? []),
          ...el.nodeIds.filter((other) => other !== id),
        ]);
  const beamEnds = new Map<number, number>();
  for (const [id, neighbours] of beamUses)
    if (neighbours.length === 1) beamEnds.set(id, neighbours[0]);
  const single = new Map<string, Element>();
  for (const [key, owner] of owners) if (owner !== null) single.set(key, owner);
  return {
    solid: solidSurfaceFaceKeys(elements),
    shell,
    owners: single,
    planeEdges: [...planeEdges]
      .filter(([key]) => single.has(key))
      .map(([, ids]) => ids),
    beamEnds,
    visibleNodes,
    refPoints: referencePointIds([...couplingGroups]),
  };
}

// The face's normal scaled by its area (by its length on an edge), pointing
// the way a positive pressure pushes against: away from the element that
// owns a solid face or a 2D section's edge, along the winding of a shell
// facet, which has no inside, out of the beam at a beam's end node (unit
// length). Null for a face no single element owns.
function outwardNormal(
  ids: readonly number[],
  corners: readonly Vec3[],
  surface: MeshSurface,
  posOf: (id: number) => Vec3 | null,
): Vec3 | null {
  const key = faceKey([...ids]);
  if (ids.length > 2 && surface.shell.has(key)) return areaNormal(corners);
  if (ids.length === 1) {
    const neighbour = surface.beamEnds.get(ids[0]);
    const before = neighbour === undefined ? null : posOf(neighbour);
    if (before === null) return null;
    const axis = sub(corners[0], before);
    const length = norm(axis);
    return length < 1e-30 ? null : scaled(axis, 1 / length);
  }
  const owner = surface.owners.get(key);
  if (owner === undefined) return null;
  const inside: Vec3 = [0, 0, 0];
  for (const id of owner.nodeIds) {
    const corner = posOf(id);
    if (corner === null) return null;
    for (let d = 0; d < 3; d++) inside[d] += corner[d] / owner.nodeIds.length;
  }
  const centre = centreOf(corners);
  if (ids.length === 2) {
    // In the section's plane, square to the edge, away from its triangle.
    const along = sub(corners[1], corners[0]);
    const length = norm(along);
    if (length < 1e-30) return null;
    const away = sub(centre, inside);
    const across = sub(away, scaled(along, dot(away, along) / length ** 2));
    const size = norm(across);
    return size < 1e-30 ? null : scaled(across, length / size);
  }
  const n = areaNormal(corners);
  return dot(n, sub(centre, inside)) < 0 ? scaled(n, -1) : n;
}

function centreOf(corners: readonly Vec3[]): Vec3 {
  const centre: Vec3 = [0, 0, 0];
  for (const c of corners)
    for (let d = 0; d < 3; d++) centre[d] += c[d] / corners.length;
  return centre;
}

// The work-equivalent force vector at every node of one force or pressure
// group, as the solver applies it:
//   point pick — the node takes its share of the total (rebuildLoads)
//   facets     — a total force by tributary area (F·Aᵢ/ΣA), a pressure as
//                p·A/k per corner: on a shell facet against its winding normal
//                (lib/solveLoads), on a solid face into the body
//   edges      — a shell edge selection (a plate's rim) takes a total force as
//                a uniform line load, q·L/2 per edge end
function groupNodalForces(
  g: NamedLoadGroup,
  input: NodalLoadInput,
  surface: MeshSurface,
  posOf: (id: number) => Vec3 | null,
): Map<number, Vec3> {
  const forces = new Map<number, Vec3>();
  const kind = loadKind(g);
  if (kind === "moment") return forces;
  const add = (id: number, f: Vec3) => {
    const acc = forces.get(id);
    forces.set(
      id,
      acc === undefined
        ? [...f]
        : [acc[0] + f[0], acc[1] + f[1], acc[2] + f[2]],
    );
  };

  for (const l of rebuildLoads([g], [...input.couplingGroups])) {
    // A point on a hidden body has nothing on screen to sit on; a coupling's
    // reference point belongs to no element and is always drawn.
    if (!surface.visibleNodes.has(l.nodeId) && !surface.refPoints.has(l.nodeId))
      continue;
    const pointForce: Vec3 = [0, 0, 0];
    pointForce[l.dof] = l.value;
    add(l.nodeId, pointForce);
  }

  const [surfaceLoad] = rebuildSurfaceLoads(
    [g],
    [...input.elements],
    [...input.couplingGroups],
    input.midSurfaceLinks,
  );
  if (surfaceLoad === undefined) return forces;
  const facets: { ids: number[]; corners: Vec3[]; scale: number }[] = [];
  const edges: { ids: number[]; corners: Vec3[] }[] = [];
  const scales = faceAreaScales(surfaceLoad);
  for (const [index, ids] of surfaceLoad.faces.entries()) {
    // The solver's face match ignores a solid's interior faces; so do glyphs.
    const key = faceKey(ids);
    if (ids.length > 2 && !surface.solid.has(key) && !surface.shell.has(key))
      continue;
    const pts = ids.map(posOf);
    if (pts.some((p) => p === null)) continue;
    const corners = pts as Vec3[];
    // The area the facet stands for (SurfaceLoad.areaScales), as the solve
    // applies it.
    if (ids.length === 2) edges.push({ ids, corners });
    else
      facets.push({
        ids,
        corners,
        scale: scales[index],
      });
  }
  const vector = loadComponents(g);

  // rebuildSurfaceLoads returns edges only when the selection spans no facet.
  if (edges.length > 0) {
    // A pressure on an edge has no area to act on; the solver refuses it.
    if (kind !== "force") return forces;
    const lengths = edges.map((e) => norm(sub(e.corners[1], e.corners[0])));
    const totalLength = lengths.reduce((s, l) => s + l, 0);
    if (totalLength < 1e-30) return forces;
    edges.forEach(({ ids }, i) => {
      const share = lengths[i] / totalLength / 2; // q·L/2 per end
      for (const id of ids) add(id, scaled(vector, share));
    });
    return forces;
  }

  const areas = facets.map((f) => norm(areaNormal(f.corners)) * f.scale);
  const totalArea = areas.reduce((s, a) => s + a, 0);
  if (totalArea < 1e-30) return forces;
  facets.forEach(({ ids, corners, scale }, i) => {
    if (areas[i] < 1e-30) return;
    let cornerForce: Vec3;
    if (kind === "force") {
      cornerForce = scaled(vector, areas[i] / totalArea / ids.length);
    } else {
      // −p·n·A/k, n the outward normal (outwardNormal): a positive pressure
      // pushes into a solid, against a shell facet's winding.
      const n = outwardNormal(ids, corners, surface, posOf);
      if (n === null) return;
      cornerForce = scaled(n, (-scale * g.totalForce) / ids.length);
    }
    for (const id of ids) add(id, cornerForce);
  });
  return forces;
}

// Per node across all groups: the direction and magnitude of its load. A node
// loaded by two groups shows the larger. Moments have no per-node form (their
// glyph is the group's double-headed axis arrow) and yield no entries.
export function nodalLoadVectors(
  input: NodalLoadInput,
): Map<number, NodalLoadVector> {
  const out = new Map<number, NodalLoadVector>();
  if (input.loadGroups.length === 0 || input.nodes.length === 0) return out;
  const posOf = positions(input.nodes);
  const surface = meshSurface(input.elements, input.couplingGroups);

  for (const g of input.loadGroups) {
    for (const [id, f] of groupNodalForces(g, input, surface, posOf)) {
      const mag = norm(f);
      if (mag < 1e-30) continue;
      const prev = out.get(id);
      if (prev && prev.mag >= mag) continue;
      out.set(id, { dir: [f[0] / mag, f[1] / mag, f[2] / mag], mag });
    }
  }
  return out;
}

function positions(nodes: readonly Node[]): (id: number) => Vec3 | null {
  const byId = new Map<number, Vec3>();
  for (const n of nodes) byId.set(n.id, [n.x, n.y, n.z]);
  return (id) => byId.get(id) ?? null;
}

// A pressure group's arrow: on the loaded face nearest the middle of its
// selection, pointing the way the pressure pushes there, −p·n̂ (n̂ from
// outwardNormal). Null for a group with nothing on screen to push on.
export function pressureArrow(
  g: NamedLoadGroup,
  input: NodalLoadInput,
): { pos: Vec3; dir: Vec3 } | null {
  if (loadKind(g) !== "pressure" || g.totalForce === 0) return null;
  const posOf = positions(input.nodes);
  const surface = meshSurface(input.elements, input.couplingGroups);
  const selected = g.faces.filter((f) => !isNodalFace(f, surface.refPoints));
  const nodeSet = new Set(selected.flatMap((f) => f.nodeIds));
  // The faces of a solid or a shell as the solve loads them (a shell's
  // bottom face wound the other way) and a beam's end node; a 2D section's
  // edges on the selection.
  const [surfaceLoad] = rebuildSurfaceLoads(
    [{ ...g, faces: selected }],
    [...input.elements],
    [...input.couplingGroups],
    input.midSurfaceLinks,
  );
  const faces = [
    ...(surfaceLoad?.faces.filter((ids) => ids.length !== 2) ?? []),
    ...surface.planeEdges.filter((ids) => ids.every((id) => nodeSet.has(id))),
  ];
  const middle: Vec3 = [0, 0, 0];
  let count = 0;
  for (const id of nodeSet) {
    const point = posOf(id);
    if (point === null || !surface.visibleNodes.has(id)) continue;
    for (let d = 0; d < 3; d++) middle[d] += point[d];
    count++;
  }
  if (count === 0) return null;
  for (let d = 0; d < 3; d++) middle[d] /= count;

  let best: { pos: Vec3; dir: Vec3; distance: number } | null = null;
  for (const ids of faces) {
    const corners = ids.map(posOf);
    if (corners.some((corner) => corner === null)) continue;
    const at = corners as Vec3[];
    const n = outwardNormal(ids, at, surface, posOf);
    if (n === null || norm(n) < 1e-30) continue;
    const pos = centreOf(at);
    const distance = norm(sub(pos, middle));
    if (best !== null && best.distance <= distance) continue;
    best = {
      pos,
      dir: scaled(n, -Math.sign(g.totalForce) / norm(n)),
      distance,
    };
  }
  return best === null ? null : { pos: best.pos, dir: best.dir };
}
