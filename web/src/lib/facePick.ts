// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Pure face-picking algorithm — no React / Three.js dependency.
// Used by MeshScene.tsx and by unit tests.

import { tr } from "../i18n/useLocale";
import { namesMessages } from "../i18n/messages/names";

export const FLAT_ANGLE = (15 * Math.PI) / 180; // flat: all neighbors within 15° of seed
export const CURVE_ANGLE = (89 * Math.PI) / 180; // curved: stop only at near-perpendicular feature edges
export const COS_FLAT = Math.cos(FLAT_ANGLE);
export const COS_CURVE = Math.cos(CURVE_ANGLE);

// Edge-pick polyline walk: stop when the turn between consecutive boundary
// segments exceeds this. Straight runs (turn ≈ 0) traverse up to sharp corners;
// a smoothly-tessellated hole/fillet loop (small per-segment turns) is walked
// whole. 50° stops at 90° corners while continuing round circles of ≥8 segments.
export const EDGE_TURN_LIMIT = (50 * Math.PI) / 180;

export type Vec3 = [number, number, number];
export type Tri = [number, number, number];

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize(v: Vec3): Vec3 {
  const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  if (len < 1e-30) return [0, 1, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export interface BoundaryMeshTopo {
  triangles: Tri[];
  edgeToTris: Map<string, number[]>;
  triNormals: Vec3[];
  // OCC face index per triangle (1-based); present when the mesh came from STEP.
  // SPARSE: a triangle that has no CAD face behind it — a mid-surface shell
  // facet the auto-shell idealisation created, or an internal face exposed by
  // hiding a body — is `undefined`, and only that triangle falls back to the
  // flood fill. Coverage is per triangle precisely because it is normally
  // partial: an all-or-nothing rule would drop exact CAD picking for the whole
  // model over a handful of facets, turning every pick into a flood fill.
  faceIds?: (number | undefined)[];
}

export interface PickedFace {
  nodeIds: number[];
  axis: "X" | "Y" | "Z";
  isMax: boolean;
  label: string;
  // Set when the pick selected a whole CAD face (CAD face ID mode).
  cadFaceId?: number;
  // The body it was picked on, for a face between two bodies (pickedSolid).
  solidId?: number;
}

// Two picked faces are the same when they reference the same set of nodes.
// pickFaceNodeIds returns a deterministic node-id set for a given CAD face, so a
// set comparison is enough to detect re-selecting an already-picked face.
export function sameFaceNodes(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/**
 * Fold a freshly picked selection into the current one.
 *
 * Re-selecting an item that is already in the selection removes it instead of
 * adding a duplicate (#264); otherwise it is appended. Items are identified by
 * their CAD face when they have one, else by their node-id set (see
 * `sameFaceNodes`). The result is relabeled "Face 1..N" (or Edge, Node, by
 * `geometry`) by position so labels stay contiguous after a toggle.
 *
 * `floodFillTri` is the clicked triangle of a face pick that had no CAD face
 * behind it. The flood fill's region depends on its seed (on a finely
 * tessellated curve it is a band around the click; on a coarse one a facet
 * strip or the whole surface), so a second click on the same surface can grow
 * a different node set. Such a click still toggles off the first flood-fill
 * selection whose nodes include all three of the clicked triangle's
 * (KOF-211). CAD-face selections are exact and keep the node-set comparison
 * only.
 */
export function toggleFaceSelection(
  current: PickedFace[],
  picked: PickedFace,
  geometry: PickGeometry,
  floodFillTri?: Tri,
): PickedFace[] {
  // A whole CAD face is that face: a shell's upper and lower faces resolve
  // to the same facets, so the same nodes (KOF-498). A face between two
  // bodies is that face on the body it was picked on (KOF-541).
  let existingIdx = current.findIndex((f) =>
    picked.cadFaceId !== undefined
      ? f.cadFaceId === picked.cadFaceId && f.solidId === picked.solidId
      : sameFaceNodes(f.nodeIds, picked.nodeIds),
  );
  if (existingIdx < 0 && floodFillTri !== undefined) {
    existingIdx = current.findIndex(
      (f) =>
        f.cadFaceId === undefined &&
        floodFillTri.every((id) => f.nodeIds.includes(id)),
    );
  }
  const next =
    existingIdx >= 0
      ? current.filter((_, i) => i !== existingIdx)
      : [...current, picked];
  return next.map((f, i) => ({
    ...f,
    label: selectionLabel(geometry, f, i + 1),
  }));
}

// The axis a picked face is snapped to, and whether it faces that axis's
// positive end: the largest component of the clicked surface's normal.
export function snapToAxis(normal: { x: number; y: number; z: number }): {
  axis: "X" | "Y" | "Z";
  isMax: boolean;
} {
  const ax = Math.abs(normal.x),
    ay = Math.abs(normal.y),
    az = Math.abs(normal.z);
  if (ax >= ay && ax >= az) return { axis: "X", isMax: normal.x > 0 };
  if (ay >= ax && ay >= az) return { axis: "Y", isMax: normal.y > 0 };
  return { axis: "Z", isMax: normal.z > 0 };
}

// What a click selects. "face" is a surface region, "edge" the boundary
// polyline near the click, "point" the single nearest node of the clicked
// facet.
export type PickGeometry = "face" | "edge" | "point";

// The name a committed selection is saved under, "Face 1" / "Node 2", in the
// language the app speaks when it is picked (KOF-470).
export function pickName(geometry: PickGeometry, index: number): string {
  const names = tr(namesMessages);
  if (geometry === "face") return names.face(index);
  if (geometry === "edge") return names.edge(index);
  return names.node(index);
}

// The number a picked selection is named by (KOF-632): a whole CAD face by
// its CAD face, as the status bar names it, and a node by its mesh node, so
// the same name is the same place in every group, while it is picked and in
// the report. Only an edge, or a face flooded on a mesh without CAD faces,
// is numbered by its `place` (from 1) in its group.
function pickNumber(
  geometry: PickGeometry,
  selection: { nodeIds: readonly number[]; cadFaceId?: number },
  place: number,
): number {
  if (geometry === "face" && selection.cadFaceId !== undefined)
    return selection.cadFaceId;
  if (geometry === "point" && selection.nodeIds.length === 1)
    return selection.nodeIds[0];
  return place;
}

// The name a selection is saved under (pickName, pickNumber).
export function selectionName(
  geometry: PickGeometry,
  selection: { nodeIds: readonly number[]; cadFaceId?: number },
  place: number,
): string {
  return pickName(geometry, pickNumber(geometry, selection, place));
}

// The name a group's face list shows for its `index`-th entry (KOF-622), in
// the language the app speaks now, so a model saved in English lists
// "Fläche 1" in German. The saved label stays as it was saved. An entry saved
// before the pick was recorded (BcFaceEntry) may be a face or an edge: its
// saved label is all that says which.
export function faceEntryName(
  entry: {
    label: string;
    nodeIds: readonly number[];
    geometry?: PickGeometry;
    cadFaceId?: number;
  },
  index: number,
): string {
  if (entry.geometry === undefined) return entry.label;
  return selectionName(entry.geometry, entry, index + 1);
}

// "Face 4 (37 nodes)" / "Node 2 (1 node)", a selection while it is picked,
// named as selectionName names it.
export function selectionLabel(
  geometry: PickGeometry,
  selection: { nodeIds: readonly number[]; cadFaceId?: number },
  place: number,
): string {
  const names = tr(namesMessages);
  const n = pickNumber(geometry, selection, place);
  const nodes = selection.nodeIds.length;
  if (geometry === "face") return names.faceSelection(n, nodes);
  if (geometry === "edge") return names.edgeSelection(n, nodes);
  return names.nodeSelection(n, nodes);
}

export function buildEdgeToTris(triangles: Tri[]): Map<string, number[]> {
  const edgeToTris = new Map<string, number[]>();
  for (let i = 0; i < triangles.length; i++) {
    const [a, b, c] = triangles[i];
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ] as [number, number][]) {
      const key = x < y ? `${x},${y}` : `${y},${x}`;
      const list = edgeToTris.get(key);
      if (list) list.push(i);
      else edgeToTris.set(key, [i]);
    }
  }
  return edgeToTris;
}

export function buildTriNormals(
  triangles: Tri[],
  getPos: (id: number) => Vec3,
): Vec3[] {
  return triangles.map(([a, b, c]) => {
    const pa = getPos(a),
      pb = getPos(b),
      pc = getPos(c);
    const AB: Vec3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const AC: Vec3 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    return normalize(cross(AB, AC));
  });
}

export function buildBoundaryMeshTopo(
  triangles: Tri[],
  getPos: (id: number) => Vec3,
  faceIds?: (number | undefined)[],
): BoundaryMeshTopo {
  return {
    triangles,
    edgeToTris: buildEdgeToTris(triangles),
    triNormals: buildTriNormals(triangles, getPos),
    faceIds,
  };
}

/**
 * Match each boundary triangle to the CAD face behind it.
 *
 * `surfaceTriangles` / `surfaceFaceIds` come from Netgen in surface-element
 * order, which differs from the boundary-extraction order, so a direct index
 * mapping would be wrong. Sorting the three vertex ids gives an order-
 * independent key that matches across both orderings.
 *
 * The result is deliberately SPARSE, and coverage is normally partial: a
 * mesh-time auto-shell model carries mid-surface facets that were never on the
 * CAD boundary, and hiding a body exposes internal faces that were never
 * surface elements. Returns undefined only when NOTHING matched — a map of
 * nothing but holes would just slow the flood fill down.
 *
 * This used to require every triangle to match, which threw away exact CAD
 * picking for the whole model over a few hundred such facets: on a freshly
 * meshed crane hook one click then selected 64 % of the mesh, because the 89°
 * curved flood fill walks a swept body end to end.
 */
export function mapTrianglesToCadFaces(
  triangles: Tri[],
  surfaceTriangles: Tri[] | null,
  surfaceFaceIds: number[] | null,
): (number | undefined)[] | undefined {
  if (
    !surfaceTriangles ||
    !surfaceFaceIds ||
    surfaceTriangles.length !== surfaceFaceIds.length
  )
    return undefined;

  const sortedKey = (p: number, q: number, r: number): string =>
    [p, q, r].sort((x, y) => x - y).join(",");
  const keyToFaceId = new Map<string, number>();
  for (let i = 0; i < surfaceTriangles.length; i++) {
    const [a, b, c] = surfaceTriangles[i];
    keyToFaceId.set(sortedKey(a, b, c), surfaceFaceIds[i]);
  }
  const mapped = triangles.map(([a, b, c]) =>
    keyToFaceId.get(sortedKey(a, b, c)),
  );
  return mapped.some((id) => id !== undefined) ? mapped : undefined;
}

/**
 * Pick a face starting from triangle `startIdx`.
 *
 * Two modes, chosen PER CLICK rather than per model:
 *   CAD face ID mode  — when the clicked triangle has an OCC face index,
 *                       instantly selects every triangle with the same index.
 *                       Topologically exact: each STEP face is selected whole.
 *   BFS flood-fill    — for a triangle with no CAD face behind it (a mid-surface
 *                       shell facet, an internal face exposed by hiding a body,
 *                       or a mesh that never came from STEP). Uses normal angle
 *                       thresholds; surface type (flat vs curved) is detected
 *                       from the seed triangle's edge-adjacent neighbours.
 *
 * When a face-id map exists, the flood fill will not cross into a triangle that
 * DOES have a CAD face: those belong to a face the user could have picked
 * exactly, and spilling into them is how a click on one shell facet used to
 * swallow a whole curved body (the 89° curved rule walks a hook end to end).
 *
 * Returns the set of node IDs belonging to the picked face.
 */
export function pickFaceNodeIds(
  startIdx: number,
  topo: BoundaryMeshTopo,
): Set<number> {
  const { triangles, edgeToTris, triNormals, faceIds } = topo;

  // ── CAD face ID mode ─────────────────────────────────────────────────────────
  const targetId = faceIds?.[startIdx];
  if (targetId !== undefined) {
    const nodeIds = new Set<number>();
    for (let i = 0; i < triangles.length; i++) {
      if (faceIds?.[i] === targetId) {
        nodeIds.add(triangles[i][0]);
        nodeIds.add(triangles[i][1]);
        nodeIds.add(triangles[i][2]);
      }
    }
    return nodeIds;
  }

  // ── BFS flood-fill fallback ──────────────────────────────────────────────────
  const seedNormal = triNormals[startIdx];
  const [sa, sb, sc] = triangles[startIdx];
  let flatCount = 0,
    curvedCount = 0;
  for (const [x, y] of [
    [sa, sb],
    [sb, sc],
    [sc, sa],
  ] as [number, number][]) {
    const key = x < y ? `${x},${y}` : `${y},${x}`;
    for (const ni of edgeToTris.get(key) ?? []) {
      if (ni !== startIdx) {
        if (Math.abs(dot(seedNormal, triNormals[ni])) > COS_FLAT) flatCount++;
        else curvedCount++;
      }
    }
  }

  // A cylinder's seed triangle typically has 2 axial neighbours (same normal,
  // flatCount=2) and 1 circumferential neighbour (rotated normal, curvedCount=1).
  // The former heuristic (flatCount >= curvedCount → 2≥1 → flat) wrongly
  // classified cylinders as flat and blocked circumferential traversal.
  // Correct rule: only treat a surface as flat when EVERY edge-adjacent
  // neighbour shares the same normal.
  const isFlat = curvedCount === 0;

  const visited = new Set<number>([startIdx]);
  const queue = [startIdx];
  const nodeIds = new Set<number>();

  while (queue.length > 0) {
    const triIdx = queue.shift()!;
    const [a, b, c] = triangles[triIdx];
    nodeIds.add(a);
    nodeIds.add(b);
    nodeIds.add(c);

    const n = triNormals[triIdx];
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ] as [number, number][]) {
      const key = x < y ? `${x},${y}` : `${y},${x}`;
      for (const ni of edgeToTris.get(key) ?? []) {
        if (visited.has(ni)) continue;
        // Never spill out of the CAD-less patch into a real CAD face.
        if (faceIds?.[ni] !== undefined) continue;
        // Flat: compare against the seed normal (stops at any corner).
        // Curved: step-to-step comparison only (traverses cylinders/fillets).
        // Absolute dot product handles inconsistent winding from the tet mesher.
        const absDot = Math.abs(
          isFlat ? dot(seedNormal, triNormals[ni]) : dot(n, triNormals[ni]),
        );
        if (absDot > (isFlat ? COS_FLAT : COS_CURVE)) {
          visited.add(ni);
          queue.push(ni);
        }
      }
    }
  }

  return nodeIds;
}

// ── Edge picking ──────────────────────────────────────────────────────────────
//
// A shell mesh is a 2D sheet, so its whole flat face is one face-pick region —
// there is no way to grab just its boundary polyline (the pulled edge of a plate,
// a supported rim) for an edge load or a supported-edge BC. Edge picking fills
// that gap: it selects the connected boundary polyline near the click.

function edgeKey(a: number, b: number): string {
  return a < b ? `${a},${b}` : `${b},${a}`;
}

/**
 * Boundary edges of a surface mesh: the triangle edges used by exactly one
 * facet. This is the used-once rule of the outer faces (`meshOuterFaces`) one
 * dimension down — for a shell sheet it yields the outer rim and any hole rims;
 * for a closed solid boundary (every edge shared by two facets) it is empty.
 * Returned as `[min, max]` node-id pairs (matching `edgeToTris` keys).
 */
export function extractBoundaryEdges(
  topo: BoundaryMeshTopo,
): [number, number][] {
  const edges: [number, number][] = [];
  for (const [key, tris] of topo.edgeToTris) {
    if (tris.length !== 1) continue;
    const [a, b] = key.split(",").map(Number);
    edges.push([a, b]);
  }
  return edges;
}

/**
 * The boundary edges whose two nodes are both in `nodeIds`, as `[min, max]`
 * node-id pairs — the polyline an edge pick selected. The viewport draws an
 * edge selection from these: a rim node set spans no triangle, so the face
 * overlay has nothing to fill. Interior edges between two picked nodes are not
 * part of the rim and are left out.
 */
export function boundaryEdgesWithin(
  nodeIds: readonly number[],
  topo: BoundaryMeshTopo,
): [number, number][] {
  const picked = new Set(nodeIds);
  return extractBoundaryEdges(topo).filter(
    ([a, b]) => picked.has(a) && picked.has(b),
  );
}

function pointSegmentDistSq(p: Vec3, a: Vec3, b: Vec3): number {
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const abLenSq = dot(ab, ab);
  const proj =
    abLenSq < 1e-30 ? 0 : Math.max(0, Math.min(1, dot(ap, ab) / abLenSq));
  const perp: Vec3 = [
    ap[0] - proj * ab[0],
    ap[1] - proj * ab[1],
    ap[2] - proj * ab[2],
  ];
  return dot(perp, perp);
}

// The boundary edge a click seeds an edge pick from: the nearest of the
// clicked triangle's boundary edges, else the globally nearest boundary edge.
function seedEdge(
  clickPoint: Vec3,
  startTriIdx: number,
  topo: BoundaryMeshTopo,
  getPos: (id: number) => Vec3,
  boundaryEdges: [number, number][],
  keyToIdx: Map<string, number>,
): number {
  const [ta, tb, tc] = topo.triangles[startTriIdx];
  const triEdges = [
    keyToIdx.get(edgeKey(ta, tb)),
    keyToIdx.get(edgeKey(tb, tc)),
    keyToIdx.get(edgeKey(tc, ta)),
  ].filter((i): i is number => i !== undefined);
  const candidates =
    triEdges.length > 0 ? triEdges : boundaryEdges.map((_, i) => i);

  let seed = candidates[0];
  let best = Infinity;
  for (const i of candidates) {
    const dist = pointSegmentDistSq(
      clickPoint,
      getPos(boundaryEdges[i][0]),
      getPos(boundaryEdges[i][1]),
    );
    if (dist < best) {
      best = dist;
      seed = i;
    }
  }
  return seed;
}

/**
 * The boundary edge an edge pick at this click starts from, as its two node
 * ids, or null when the mesh has no boundary edge. On a shell whose rim edges
 * know the CAD face they came from (lib/shellRim), this edge names the face
 * the click selects whole.
 */
export function pickEdgeSeed(
  clickPoint: Vec3,
  startTriIdx: number,
  topo: BoundaryMeshTopo,
  getPos: (id: number) => Vec3,
): [number, number] | null {
  const boundaryEdges = extractBoundaryEdges(topo);
  if (boundaryEdges.length === 0) return null;
  const keyToIdx = new Map<string, number>();
  boundaryEdges.forEach((e, i) => keyToIdx.set(edgeKey(e[0], e[1]), i));
  return boundaryEdges[
    seedEdge(clickPoint, startTriIdx, topo, getPos, boundaryEdges, keyToIdx)
  ];
}

/**
 * Pick the connected boundary polyline of a shell mesh near a click.
 *
 * The seed is the boundary edge nearest the click point — preferring the edges
 * of the clicked triangle (`startTriIdx`) so a click on the rim grabs the rim it
 * is on, falling back to the globally nearest boundary edge when the clicked
 * triangle is interior. From the seed the walk extends along both directions,
 * stepping to the next boundary edge whenever the turn between consecutive
 * segment directions stays within `EDGE_TURN_LIMIT` (see face-pick's analogous
 * feature-angle walk). It stops at sharp corners and closes round smooth loops.
 *
 * Returns the set of node IDs on the picked polyline — the same node-id-set
 * shape `pickFaceNodeIds` returns, so group creation, storage and the solve
 * path (the shell edge fallback in `loadedFaces`) need no changes.
 */
export function pickEdgeNodeIds(
  clickPoint: Vec3,
  startTriIdx: number,
  topo: BoundaryMeshTopo,
  getPos: (id: number) => Vec3,
): Set<number> {
  const boundaryEdges = extractBoundaryEdges(topo);
  if (boundaryEdges.length === 0) return new Set();

  const keyToIdx = new Map<string, number>();
  boundaryEdges.forEach((e, i) => keyToIdx.set(edgeKey(e[0], e[1]), i));

  // Seed: the boundary edges of the clicked triangle, else all edges.
  const seed = seedEdge(
    clickPoint,
    startTriIdx,
    topo,
    getPos,
    boundaryEdges,
    keyToIdx,
  );

  const vertexToEdges = new Map<number, number[]>();
  for (let i = 0; i < boundaryEdges.length; i++) {
    for (const v of boundaryEdges[i]) {
      const list = vertexToEdges.get(v);
      if (list) list.push(i);
      else vertexToEdges.set(v, [i]);
    }
  }

  const other = (edge: number, v: number): number =>
    boundaryEdges[edge][0] === v
      ? boundaryEdges[edge][1]
      : boundaryEdges[edge][0];
  const dir = (from: number, to: number): Vec3 => {
    const pa = getPos(from),
      pb = getPos(to);
    return normalize([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]]);
  };

  const selected = new Set<number>([seed]);
  for (const startVertex of boundaryEdges[seed]) {
    let currentEdge = seed;
    let tip = startVertex; // growing end of the polyline
    let travelDir = dir(other(currentEdge, tip), tip);
    for (;;) {
      let nextEdge = -1;
      let bestTurn = EDGE_TURN_LIMIT;
      for (const e of vertexToEdges.get(tip) ?? []) {
        if (e === currentEdge || selected.has(e)) continue;
        const nextDir = dir(tip, other(e, tip));
        const turn = Math.acos(
          Math.max(-1, Math.min(1, dot(travelDir, nextDir))),
        );
        if (turn < bestTurn) {
          bestTurn = turn;
          nextEdge = e;
        }
      }
      if (nextEdge < 0) break;
      selected.add(nextEdge);
      const nextTip = other(nextEdge, tip);
      travelDir = dir(tip, nextTip);
      currentEdge = nextEdge;
      tip = nextTip;
    }
  }

  const nodeIds = new Set<number>();
  for (const e of selected) {
    nodeIds.add(boundaryEdges[e][0]);
    nodeIds.add(boundaryEdges[e][1]);
  }
  return nodeIds;
}

// ── Point picking ─────────────────────────────────────────────────────────────

/**
 * The reference point nearest a click, and how far away it was.
 *
 * A reference point is not part of any surface, so the ray never reports it —
 * the click always lands on the mesh behind it. Whether the user meant the point
 * or the node behind it is therefore a DISTANCE question, decided here rather
 * than left to the depth ordering of two overlapping meshes: a marker drawn on
 * the face it couples sits fractionally behind that face, so the surface always
 * wins the raycast even when the point is what was clicked.
 */
export function nearestReferencePoint(
  clickPoint: Vec3,
  points: { nodeId: number; point: Vec3 }[],
): { nodeId: number; distSq: number } | null {
  let nearest: { nodeId: number; distSq: number } | null = null;
  for (const { nodeId, point } of points) {
    const distSq =
      (clickPoint[0] - point[0]) ** 2 +
      (clickPoint[1] - point[1]) ** 2 +
      (clickPoint[2] - point[2]) ** 2;
    if (!nearest || distSq < nearest.distSq) nearest = { nodeId, distSq };
  }
  return nearest;
}

/**
 * Pick the single node nearest the click, among the vertices of the clicked
 * facet.
 *
 * Restricting the candidates to the clicked triangle is what makes this exact:
 * a global nearest-node search over the whole mesh would happily return a node
 * on the far side of the model that happens to project closer in space, and the
 * user would have selected something they cannot see. The ray already told us
 * which facet was hit; the node they meant is one of its three corners.
 *
 * Returns a one-element set, the same node-id-set shape the face and edge picks
 * return, so group creation, storage and the viewport need no special case.
 */
export function pickPointNodeId(
  clickPoint: Vec3,
  startTriIdx: number,
  topo: BoundaryMeshTopo,
  getPos: (id: number) => Vec3,
): Set<number> {
  const triangle = topo.triangles[startTriIdx];
  if (!triangle) return new Set();
  let nearest = triangle[0];
  let best = Infinity;
  for (const nodeId of triangle) {
    const pos = getPos(nodeId);
    const distSq =
      (clickPoint[0] - pos[0]) ** 2 +
      (clickPoint[1] - pos[1]) ** 2 +
      (clickPoint[2] - pos[2]) ** 2;
    if (distSq < best) {
      best = distSq;
      nearest = nodeId;
    }
  }
  return new Set([nearest]);
}

/**
 * The body (CAD solid) a picked surface triangle lies on, from the bodies
 * whose tetrahedra own it (surfaceTriangleOwners, 0 for none): the one shown
 * owner. Undefined when no shown body owns it, or two do — a face between two
 * bodies, both on screen, is inside the part and belongs to neither alone.
 * Recorded on a pick of an interface face so the entry keeps to its body's
 * side once the interface is removed (KOF-541, BcFaceEntry.solidId).
 */
export function pickedSolid(
  owners: readonly number[],
  hiddenSolids: ReadonlySet<number>,
): number | undefined {
  const shown = new Set(
    owners.filter((body) => body !== 0 && !hiddenSolids.has(body)),
  );
  return shown.size === 1 ? [...shown][0] : undefined;
}
