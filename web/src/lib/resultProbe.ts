// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Result probes (KOF-389): the plotted field and the displacement vector read
// at a point the user clicked on the result. Pure, no React / Three.js.
//
// A probe is anchored to the CAD face it was placed on and to a point in model
// space (undeformed, mm). It is resolved on every read: the nearest point of
// that face's surface triangles on the current mesh, found with the hand
// check's face lookup (meshCadFaceTriangles). So a probe stays on its face
// across a re-mesh and shows the new solve's value. Where the clicked triangle
// has no CAD face behind it, the probe holds that triangle instead and is
// valid on that mesh only.

import type {
  Element,
  Node,
  Property,
  ResultType,
  SolverResult,
} from "../store/modelStore";
import { meshCadFaceTriangles, type CadFacedMesh } from "./handCheck";
import {
  extremeNode,
  nodeExtremes,
  plottedField,
  valueAtElementNode,
  type PlottedField,
  type ResultAveraging,
} from "./resultField";
import type { ShellSurface } from "./stressFields";
import { axisAcross, type PlaneFrame } from "./planeBasis";
import { intlTag, tr } from "../i18n/useLocale";
import { formatSignificant } from "../i18n/numbers";
import { resultFieldMessages, resultsMessages } from "../i18n/messages/results";

type Vec3 = [number, number, number];
type Tri = [number, number, number];

export type ResultProbe = {
  // Shown as "P<id>"; never reused within a model.
  id: number;
  // Where the probe was placed, on the undeformed surface (mm).
  point: Vec3;
} & (
  { cadFaceId: number; triangle?: never } | { triangle: Tri; cadFaceId?: never }
);

export interface ProbeModel extends CadFacedMesh {
  nodes: Node[];
  elements: Element[];
  // A shell facet's thickness weighs it in the stress averaged to the nodes.
  properties: Property[];
  result: SolverResult;
}

export type ProbeReading =
  | {
      kind: "value";
      // The point read, on the current mesh's undeformed surface (mm).
      at: Vec3;
      // Its distance from the point the probe was placed at (mm): a point
      // typed between a curved face and its facets is read at the nearest
      // facet point (KOF-447, KOF-665), and the panel says so (KOF-622).
      offset: number;
      // The displacement vector there (mm).
      displacement: Vec3;
      // The plotted field there, interpolated from the values the colour map
      // draws on that face, in the field's unit (resultUnit).
      value: number;
    }
  | { kind: "unreadable"; reason: string };

export const probeLabel = (probe: { id: number }) => `P${probe.id}`;

// Significant digits the probe details show a coordinate to
// (formatHandCheckValue).
const SHOWN_DIGITS = 4;

/**
 * Whether a probe reads a point visibly away from where it was placed
 * (KOF-622): a typed point off the surface is read at the nearest surface
 * point (KOF-447). Within half the last shown digit of the largest coordinate
 * the two are the same point on screen.
 */
export function readsElsewhere(reading: {
  at: readonly number[];
  offset: number;
}): boolean {
  const largest = Math.max(...reading.at.map(Math.abs));
  if (largest === 0) return reading.offset > 0;
  const lastDigit = 10 ** (Math.floor(Math.log10(largest)) - SHOWN_DIGITS + 1);
  return reading.offset > lastDigit / 2;
}

// Barycentric weights of the point of triangle (a, b, c) nearest to p
// (Ericson, Real-Time Collision Detection, 5.1.5).
function closestWeights(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const sub = (u: Vec3, v: Vec3): Vec3 => [
    u[0] - v[0],
    u[1] - v[1],
    u[2] - v[2],
  ];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const alongAB = d1 / (d1 - d3);
    return [1 - alongAB, alongAB, 0];
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const alongAC = d2 / (d2 - d6);
    return [1 - alongAC, 0, alongAC];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const alongBC = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - alongBC, alongBC];
  }
  const denom = 1 / (va + vb + vc);
  const wb = vb * denom;
  const wc = vc * denom;
  return [1 - wb - wc, wb, wc];
}

const distance = (u: Vec3, v: Vec3) =>
  Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);

const blend = (w: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 => [
  w[0] * a[0] + w[1] * b[0] + w[2] * c[0],
  w[0] * a[1] + w[1] * b[1] + w[2] * c[1],
  w[0] * a[2] + w[1] * b[2] + w[2] * c[2],
];

// The point of the undeformed triangle that a click on the deformed one
// stands for: the same barycentric weights, applied to the undeformed corners.
export function undeformedPoint(
  deformed: [Vec3, Vec3, Vec3],
  undeformed: [Vec3, Vec3, Vec3],
  clicked: Vec3,
): Vec3 {
  return blend(closestWeights(clicked, ...deformed), ...undeformed);
}

const sentence = (message: string) => {
  const text = message.charAt(0).toUpperCase() + message.slice(1);
  return text.endsWith(".") ? text : `${text}.`;
};

// The field the colour map draws for `field`. Throws when the result does not
// belong to this mesh or lacks the field.
function drawnField(
  model: ProbeModel,
  field: ResultType,
  surface: ShellSurface,
  averaging: ResultAveraging,
): PlottedField {
  const { nodes, elements, properties, result } = model;
  const disp = result.displacements;
  if (disp.length !== 3 * nodes.length)
    throw new Error(
      tr(resultsMessages).resultOfOtherMesh(disp.length, nodes.length),
    );
  const values = plottedField(
    result,
    field,
    nodes,
    elements,
    properties,
    surface,
    averaging,
  );
  if (!values)
    throw new Error(
      field === "Von Mises stress"
        ? tr(resultsMessages).noVonMises
        : tr(resultsMessages).noField(tr(resultFieldMessages)[field]),
    );
  return values;
}

// The element a surface triangle lies on: the first, in model order, that has
// all three of its nodes. An outer face has one; a face between elements, where
// a plot that leaves them unaveraged has a value on either side, reads the
// first.
function elementOfTriangle(
  elements: readonly Element[],
  byNode: ReadonlyMap<number, readonly number[]>,
  [a, b, c]: Tri,
): number {
  const candidates = byNode.get(a) ?? [];
  const found = candidates.find((e) => {
    const ids = elements[e].nodeIds;
    return ids.includes(b) && ids.includes(c);
  });
  if (found === undefined)
    throw new Error(tr(resultsMessages).probeNoElement(a, b, c));
  return found;
}

// Half the thickness of the shell whose facet `triangle` is, or 0 where it is
// the face of a solid.
function shellHalfThickness(
  triangle: Tri,
  model: { elements: readonly Element[]; properties: readonly Property[] },
): number {
  const facet = model.elements.find(
    (e) =>
      e.type === "CTRIA3" && triangle.every((id) => e.nodeIds.includes(id)),
  );
  if (facet === undefined) return 0;
  const property = model.properties.find((p) => p.id === facet.propertyId);
  if (property?.thickness === undefined)
    throw new Error(
      `shell facet ${facet.id} has no thickness (section ${facet.propertyId})`,
    );
  return property.thickness / 2;
}

function unitNormal(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const toB = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const toC = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const normal: Vec3 = [
    toB[1] * toC[2] - toB[2] * toC[1],
    toB[2] * toC[0] - toB[0] * toC[2],
    toB[0] * toC[1] - toB[1] * toC[0],
  ];
  const length = Math.hypot(...normal);
  return [normal[0] / length, normal[1] / length, normal[2] / length];
}

// The farthest a CAD face can lie from its facet `t`. On a face curved no
// tighter than the facet's longest edge L, a chord sags at most
// R − √(R² − L²/4) ≤ L·(1 − √3/2). Where the face is tighter, its facets
// show it: with the angle θ to the next facet on the face, the sag is at
// most L·tan(θ/2)/√3, the small-angle sag of an equilateral facet on a
// sphere (a cylinder's, L/2·tan(θ/4), is less), and never more than the
// facet's circumradius L/√3.
function facetSag(
  t: number,
  triangles: readonly Tri[],
  faceIds: readonly number[] | null | undefined,
  position: (id: number) => Vec3,
): number {
  const [a, b, c] = triangles[t].map(position);
  const edge = Math.max(distance(a, b), distance(b, c), distance(c, a));
  const normal = unitNormal(a, b, c);
  let tangent = 0;
  if (faceIds)
    triangles.forEach((other, k) => {
      if (k === t || faceIds[k] !== faceIds[t]) return;
      if (other.filter((id) => triangles[t].includes(id)).length !== 2) return;
      const [p, q, r] = other.map(position);
      const next = unitNormal(p, q, r);
      const cos = Math.min(
        1,
        Math.max(
          -1,
          normal[0] * next[0] + normal[1] * next[1] + normal[2] * next[2],
        ),
      );
      tangent = Math.max(tangent, Math.tan(Math.acos(cos) / 2));
    });
  return (
    edge * Math.max(1 - Math.sqrt(3) / 2, Math.min(1, tangent) / Math.sqrt(3))
  );
}

// A probe anchor for a point given by its coordinates (KOF-447): the CAD face
// of the surface triangle nearest the point (or that triangle, where it has no
// CAD face), so the probe reads the point as one placed there by a click. A
// point on an edge between faces reads the same either way: the plotted field
// is continuous at the nodes. A point away from the surface is refused; a
// shell's surface lies half its thickness off its mid-surface facets.
export function anchorAtPoint(
  point: Vec3,
  model: CadFacedMesh & {
    nodes: Node[];
    elements: readonly Element[];
    properties: readonly Property[];
  },
): { point: Vec3 } & ({ cadFaceId: number } | { triangle: Tri }) {
  if (!point.every(Number.isFinite))
    throw new Error(`A probe point must be finite, got ${point.join(", ")}`);
  const { surfaceTriangles, surfaceFaceIds, nodes } = model;
  if (!surfaceTriangles || surfaceTriangles.length === 0)
    throw new Error(tr(resultsMessages).noSurfaceTriangles);
  if (surfaceFaceIds && surfaceFaceIds.length !== surfaceTriangles.length)
    throw new Error(
      `the mesh has ${surfaceTriangles.length} surface triangles but ${surfaceFaceIds.length} CAD face ids`,
    );
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const position = (id: number): Vec3 => {
    const i = index.get(id);
    if (i === undefined)
      throw new Error(
        `A surface triangle refers to node ${id}, which is not in the mesh`,
      );
    return [nodes[i].x, nodes[i].y, nodes[i].z];
  };
  let best = -1;
  let bestDist = Infinity;
  surfaceTriangles.forEach((tri, t) => {
    const [a, b, c] = tri.map(position);
    const at = blend(closestWeights(point, a, b, c), a, b, c);
    const dist =
      (at[0] - point[0]) ** 2 +
      (at[1] - point[1]) ** 2 +
      (at[2] - point[2]) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = t;
    }
  });
  // Farther off than the CAD face can be from its facet, the point is inside
  // the part or outside it, and reading the surface instead would move the
  // probe without a word (KOF-665).
  const gap = Math.sqrt(bestDist);
  const reach =
    facetSag(best, surfaceTriangles, surfaceFaceIds, position) +
    shellHalfThickness(surfaceTriangles[best], model);
  if (gap > reach)
    throw new Error(
      tr(resultsMessages).probeOffSurface(formatSignificant(gap, 3, intlTag())),
    );
  const cadFaceId = surfaceFaceIds?.[best];
  return cadFaceId !== undefined
    ? { point, cadFaceId }
    : { point, triangle: [...surfaceTriangles[best]] };
}

export interface ExtremeReading {
  nodeId: number;
  // The node, undeformed (mm), and its displacement vector (mm).
  at: Vec3;
  displacement: Vec3;
  value: number;
}

// The min/max probes: the nodes where the plotted field is lowest and highest
// (the first such node on a tie), over every value the plot draws there, like
// the legend range and the panel's Min and max rows, so the probes show the
// same numbers.
export function fieldExtremes(
  model: ProbeModel,
  field: ResultType,
  surface: ShellSurface,
  averaging: ResultAveraging,
): { min: ExtremeReading; max: ExtremeReading } {
  const { nodes, elements, result } = model;
  if (nodes.length === 0) throw new Error(tr(resultsMessages).noNodes);
  const drawn = drawnField(model, field, surface, averaging);
  const lows = nodeExtremes(drawn, nodes, elements, "min");
  const highs = nodeExtremes(drawn, nodes, elements, "max");
  const lo = extremeNode(lows, "min");
  const hi = extremeNode(highs, "max");
  const disp = result.displacements;
  const reading = (i: number, value: number): ExtremeReading => ({
    nodeId: nodes[i].id,
    at: [nodes[i].x, nodes[i].y, nodes[i].z],
    displacement: [disp[3 * i], disp[3 * i + 1], disp[3 * i + 2]],
    value,
  });
  return { min: reading(lo, lows[lo]), max: reading(hi, highs[hi]) };
}

// Reads every probe on the current mesh and result. A probe that cannot be
// read (its face is gone, the result belongs to another mesh) is reported as
// unreadable with the reason, without affecting the others.
export function readProbes(
  probes: readonly ResultProbe[],
  model: ProbeModel,
  field: ResultType,
  surface: ShellSurface,
  averaging: ResultAveraging,
): ProbeReading[] {
  const { nodes, elements } = model;
  const disp = model.result.displacements;
  let drawn: PlottedField;
  try {
    drawn = drawnField(model, field, surface, averaging);
  } catch (err) {
    const reason = sentence(err instanceof Error ? err.message : String(err));
    return probes.map(() => ({ kind: "unreadable", reason }));
  }
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const byNode = new Map<number, number[]>();
  elements.forEach((element, e) => {
    for (const id of element.nodeIds) {
      const list = byNode.get(id);
      if (list) list.push(e);
      else byNode.set(id, [e]);
    }
  });
  // The drawn value at the corners of a surface triangle: the node's own for
  // a node field, its element's for an element field.
  const cornerValues = (tri: Tri, corners: Vec3): Vec3 => {
    const nodeValues = drawn.nodeValues;
    if (nodeValues)
      return [
        nodeValues[corners[0]],
        nodeValues[corners[1]],
        nodeValues[corners[2]],
      ];
    const owner = elementOfTriangle(elements, byNode, tri);
    const element = elements[owner];
    return [
      valueAtElementNode(drawn, owner, element, tri[0]),
      valueAtElementNode(drawn, owner, element, tri[1]),
      valueAtElementNode(drawn, owner, element, tri[2]),
    ];
  };

  const nodeAt = (nodeId: number): number => {
    const i = index.get(nodeId);
    if (i === undefined)
      throw new Error(tr(resultsMessages).probeNodeGone(nodeId));
    return i;
  };
  const position = (i: number): Vec3 => [nodes[i].x, nodes[i].y, nodes[i].z];
  const displacement = (i: number): Vec3 => [
    disp[3 * i],
    disp[3 * i + 1],
    disp[3 * i + 2],
  ];

  return probes.map((probe): ProbeReading => {
    try {
      const candidates: Tri[] =
        probe.cadFaceId !== undefined
          ? meshCadFaceTriangles([probe.cadFaceId], model)
          : [probe.triangle];
      let best: {
        at: Vec3;
        weights: Vec3;
        corners: Vec3;
        tri: Tri;
      } | null = null;
      let bestDist = Infinity;
      for (const tri of candidates) {
        const corners: Vec3 = [nodeAt(tri[0]), nodeAt(tri[1]), nodeAt(tri[2])];
        const [a, b, c] = corners.map(position);
        const weights = closestWeights(probe.point, a, b, c);
        const at = blend(weights, a, b, c);
        const dist =
          (at[0] - probe.point[0]) ** 2 +
          (at[1] - probe.point[1]) ** 2 +
          (at[2] - probe.point[2]) ** 2;
        if (dist < bestDist) {
          bestDist = dist;
          best = { at, weights, corners, tri };
        }
      }
      if (!best) throw new Error(tr(resultsMessages).probeFaceGone);
      const { at, weights, corners, tri } = best;
      const [i, j, k] = corners;
      const values = cornerValues(tri, corners);
      return {
        kind: "value",
        at,
        offset: Math.sqrt(bestDist),
        displacement: blend(
          weights,
          displacement(i),
          displacement(j),
          displacement(k),
        ),
        value:
          weights[0] * values[0] +
          weights[1] * values[1] +
          weights[2] * values[2],
      };
    } catch (err) {
      return {
        kind: "unreadable",
        reason: sentence(err instanceof Error ? err.message : String(err)),
      };
    }
  });
}

export type ProbeAxis = "x" | "y" | "z";
const PROBE_AXES: readonly ProbeAxis[] = ["x", "y", "z"];

/** The coordinates a probe at a typed point asks for: x, y and z
 *  on a 3D model; on a 2D model whose plane lies across an axis, the two in
 *  the plane, as the third is the plane's. A tilted plane asks for all three
 *  and the probe reads the nearest point of the section. */
export function probePointAxes(
  plane: Pick<PlaneFrame, "normal"> | null,
): ProbeAxis[] {
  if (plane === null) return [...PROBE_AXES];
  const across = axisAcross(plane.normal);
  return PROBE_AXES.filter((_, k) => k !== across);
}

/** The point a probe is asked at: `typed` holds the coordinates
 *  probePointAxes asks for, in its order; a 2D plane gives the rest. */
export function probePoint(
  plane: Pick<PlaneFrame, "normal" | "origin"> | null,
  typed: readonly number[],
): Vec3 {
  const axes = probePointAxes(plane);
  if (typed.length !== axes.length)
    throw new Error(
      `a probe point needs ${axes.join(", ")}, got ${typed.length} values`,
    );
  const point: Vec3 = [0, 0, 0];
  PROBE_AXES.forEach((axis, k) => {
    const at = axes.indexOf(axis);
    if (at >= 0) point[k] = typed[at];
    else if (plane !== null) point[k] = plane.origin[k];
  });
  return point;
}
