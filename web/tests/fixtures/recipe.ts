// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Builds an example from its recipe (examples/validation/lib/recipe.mjs) the way
// a user does (KOF-322): every modelling step — import, splits, element type,
// mesh, material, supports, loads, solve — is a real click or keystroke in the
// app. Faces are picked by clicking the screen projection of the recipe's `at`
// point, from a camera direction that shows it, and every pick is checked
// against the CAD face that point lies on. On a shell, a face through the wall
// is not on the mesh: it collapsed to an edge of the mid-surface, which is
// picked with Edge selection, by clicking the shell next to that edge.
//
// The store is only READ here (to verify picks and to compute the read-out), never
// written. Where the app has no control for a step the recipe asks for, the
// driver throws a MissingUiCapability naming it instead of reaching around the UI.

import { COMPLIANCE_UNIT } from "../../src/lib/topOptSettings";
import type { ShellSurface, StressField } from "../../src/lib/stressFields";
import { expect, type Page } from "@playwright/test";
import { geometryCounts, importStepText } from "./split";
import { clickViewportAt, lookFrom } from "./viewport";
import {
  addBoundary,
  addMaterial,
  openBody,
  openTree,
  type MeshEntry,
} from "./tree";
import {
  DEFLECTION_RELATIVE,
  isPlaneDiscretization,
  readoutQuantity,
  validateRecipe,
} from "../../../examples/validation/lib/recipe.mjs";
import { loadEngine } from "../../../examples/shell-coupling/lib.mjs";
import {
  modelShellRim,
  shellRimFaces,
  type ShellRim,
} from "../../src/lib/shellRim";
import type { PlaneEdge } from "../../src/lib/planeLoads";
import {
  NETGEN_OPTIONS,
  TESSELLATION_OPTIONS,
} from "../../src/lib/engineOptions";
import { solidMaxSizes } from "../../src/lib/regions";
import { probePointAxes } from "../../src/lib/resultProbe";

// ── The recipe contract, typed (mirrors the JSDoc in lib/recipe.mjs) ──────────

export type Point = [number, number, number];
export type Axis = 0 | 1 | 2;
export interface FaceRef {
  at: Point;
}
export interface Split {
  mode: "faces" | "bodies";
  faces?: FaceRef[];
  origin: Point;
  normal: Point;
}
export interface MeshStep {
  maxElementSize: number;
  // Absent: maxElementSize / 10, the worker's default (recipe.mjs MeshStep).
  minElementSize?: number;
  order: 1 | 2;
  localSizes?: { faces: FaceRef[]; size: number }[];
}
export type PlaneBasisStep =
  | { kind: "face"; at: Point }
  | { kind: "plane"; normal: Point; offset: number };
// One body's element type in a mixed recipe, the body named by a point on
// one of its faces (recipe.mjs BodyType).
export type BodyType =
  | { body: FaceRef; kind: "solid" }
  | { body: FaceRef; kind: "shell"; thickness: number }
  | { body: FaceRef; kind: "beam" };
export type Discretization =
  | { kind: "solid" }
  | { kind: "shell"; thickness: number }
  | { kind: "mixed"; bodies: BodyType[] }
  | {
      kind: "planeStress" | "planeStrain";
      basis: PlaneBasisStep;
      thickness: number;
    };

export type PlaneDiscretizationStep = Extract<
  Discretization,
  { basis: PlaneBasisStep }
>;

// The recipe contract's own predicate (lib/recipe.mjs), as a type guard.
export const isPlaneKind = (
  discretization: Discretization,
): discretization is PlaneDiscretizationStep =>
  isPlaneDiscretization(discretization);
export interface Material {
  name: string;
  young: number;
  poisson: number;
  density: number;
  // Thermal expansion α (1/°C); absent: none (recipe.mjs Material).
  expansion?: number;
}
export interface Support {
  name: string;
  faces: FaceRef[];
  dofs: number[];
  value: number;
}
export interface Load {
  name: string;
  kind: "force" | "pressure" | "moment";
  faces: FaceRef[];
  components?: Point;
  value?: number;
  axis?: Axis;
}
interface ProbeCommon {
  unit: string;
  divideBy?: number;
}
export type Probe =
  | (ProbeCommon & {
      kind: "displacement";
      component: Axis;
      faces?: FaceRef[];
      at?: Point;
    })
  | (ProbeCommon & { kind: "twist"; axis: Axis; faces: FaceRef[] })
  | (ProbeCommon & {
      kind: "stress";
      field: "vonMises";
      stat: "max";
      faces?: FaceRef[];
    })
  | (ProbeCommon & {
      kind: "stress";
      field: StressField;
      surface?: ShellSurface;
      at: Point;
    })
  // The normal force of the recipe's contact of that name (N).
  | (ProbeCommon & { kind: "contactForce"; contact: string });

// A stress field read at a point: read in the Results panel, not from a
// snapshot (readStressAtPoint).
export const isPointStressProbe = (
  probe: Probe,
): probe is Extract<Probe, { at: Point; kind: "stress" }> =>
  probe.kind === "stress" && "at" in probe && probe.at !== undefined;
export interface Readout {
  // Its entry in web/src/i18n/messages/handCheck.ts (recipe.mjs Readout).
  quantityKey: string;
  probe: Probe;
  formula: string;
  reference: number;
}
// The Optimize panel's settings (SIMP, minimum compliance).
export interface OptimizeStep {
  objective: "min_compliance";
  volumeFraction: number;
  penalty: number;
  filterRadius: number;
  moveLimit: number;
  maxIterations: number;
  tolerance: number;
  projection: boolean;
  keepLoadsAndSupportsSolid: boolean;
}
// An optimum has no closed form: the read-out is the run's final compliance.
export interface ComplianceReadout {
  quantity: string;
  probe: { kind: "compliance"; unit: "N·mm" };
}
// A region of a material of its own (recipe.mjs RegionMaterial), named by a
// point on one of its faces.
export interface RegionMaterial {
  region: FaceRef;
  material: Material;
}
export interface Tie {
  name: string;
  facesA: FaceRef[];
  facesB: FaceRef[];
  extent: "full" | "region";
  searchDistance?: number;
  method: "mpc" | "merge";
}
// A frictionless contact (recipe.mjs Contact): its two surfaces, picked as
// for a tie, and its sliding.
export interface Contact {
  name: string;
  facesA: FaceRef[];
  facesB: FaceRef[];
  sliding?: "finite";
}
// A surface-to-point coupling: the faces it grips, how, and the "Place at"
// choice its reference point takes, by its label.
export interface CouplingStep {
  faces: FaceRef[];
  kind: "distributing" | "kinematic";
  placeAt: string;
}
interface RecipeSteps {
  step: () => string;
  splits: Split[];
  discretization: Discretization;
  mesh: MeshStep;
  material: Material;
  // Absent: every region is of `material` (recipe.mjs Recipe).
  regionMaterials?: RegionMaterial[];
  supports: Support[];
  loads: Load[];
  // Absent: the model has no tie (recipe.mjs Recipe).
  ties?: Tie[];
  // Absent: the model has no contact (recipe.mjs Recipe).
  contacts?: Contact[];
  // Absent: small deformation (recipe.mjs Recipe).
  largeDeformation?: { increments: number };
  // Absent: the model has no coupling. Specs only; no case module has one.
  couplings?: CouplingStep[];
  // Absent: no temperature change (recipe.mjs Recipe).
  temperature?: { formula: string };
}
export interface StaticRecipe extends RecipeSteps {
  optimize?: undefined;
  readout: Readout;
}
export interface OptimizationRecipe extends RecipeSteps {
  optimize: OptimizeStep;
  readout: ComplianceReadout;
}
export type Recipe = StaticRecipe | OptimizationRecipe;
// What buildByHand performs: a recipe's steps, without its read-out.
export type BuildSteps = RecipeSteps & { optimize?: OptimizeStep };

// A recipe from a case module (plain JS): checked by the contract's own
// validator, which throws a precise error on the first problem.
// What a read-out compares, in English, as the example's page words it.
export const readoutName = (readout: Readout | ComplianceReadout): string =>
  readoutQuantity(readout);

export function asRecipe(id: string, raw: unknown): Recipe {
  validateRecipe(id, raw);
  return raw as Recipe;
}

// The app cannot do a step the recipe asks for. Thrown, never worked around.
export class MissingUiCapability extends Error {
  constructor(step: string, missing: string) {
    super(`GUI cannot ${step}: ${missing}`);
    this.name = "MissingUiCapability";
  }
}

// ── Reading the app (assertions and the read-out only) ────────────────────────

interface StoreNode {
  id: number;
  x: number;
  y: number;
  z: number;
}
interface StoreFace {
  cadFaceId?: number;
  geometry?: string;
  nodeIds: number[];
}
export interface Snapshot {
  tess: {
    points: Point[];
    triangles: Point[];
    faceIds: number[];
    bodyIds: number[];
  };
  nodes: StoreNode[];
  elements: { type: string; nodeIds: number[]; propertyId: number }[];
  surfaceTriangles: Point[];
  surfaceFaceIds: number[];
  properties: {
    id: number;
    discretization?: string;
    thickness?: number;
    sourceBodyId?: number;
    materialId: number;
    // The body a region belongs to (lib/regions); absent on a body.
    body?: number;
    // A Beam body's end faces and the centroids its axis runs between,
    // once a mesh made it a beam (KOF-552).
    beamBody?: {
      startFace: number;
      endFace: number;
      start: Point;
      end: Point;
      length: number;
    };
  }[];
  materials: { id: number; young: number; poisson: number }[];
  bcGroups: {
    name: string;
    dofs: number[];
    value: number;
    faces: StoreFace[];
  }[];
  loadGroups: {
    name: string;
    kind?: string;
    dof: number;
    totalForce: number;
    components?: Point;
    faces: StoreFace[];
  }[];
  tieGroups: {
    name: string;
    facesA: StoreFace[];
    facesB: StoreFace[];
    extent: string;
    searchDistance: number;
    method: string;
  }[];
  contactGroups: {
    name: string;
    facesA: StoreFace[];
    facesB: StoreFace[];
    finiteSliding: boolean;
  }[];
  // The normal force each contact carried, in contactGroups' order, as its
  // Contact section sums it; null when the result has no contact.
  contactForces: number[] | null;
  elementOrder: number;
  // The 2D section's edges on the part's CAD faces (KOF-522); null for a 3D
  // mesh.
  planeEdges: PlaneEdge[] | null;
  displacements: number[] | null;
  // The von Mises stress per node as the app plots it, null when the result
  // carries none.
  nodalVonMises: number[] | null;
}

export function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: { getState(): Record<string, unknown> };
      }
    ).__kofemStore.getState();
    const surface = st.stepSurface as {
      points: Point[];
      triangles: Point[];
      faceIds?: number[];
      bodyIds?: number[];
    } | null;
    if (!surface || !surface.faceIds || !surface.bodyIds)
      throw new Error(
        "snapshot: no CAD geometry with face and body ids is loaded",
      );
    const result = st.result as {
      displacements: Float64Array;
      vonMises?: Float64Array;
      contact?: {
        pressure: Float64Array;
        area: Float64Array;
        contactIndex: Uint32Array;
      } | null;
    } | null;
    const groups = st.contactGroups as Snapshot["contactGroups"];
    const contact = result?.contact ?? null;
    const contactForces =
      contact === null
        ? null
        : groups.map((_, index) => {
            let force = 0;
            contact.contactIndex.forEach((own, node) => {
              if (own === index)
                force += contact.pressure[node] * contact.area[node];
            });
            return force;
          });
    const plotted = (type: "Von Mises stress"): number[] => {
      const viewport = (
        window as unknown as {
          __kofemViewport?: {
            plottedField(type: string): number[] | null;
          };
        }
      ).__kofemViewport;
      if (!viewport)
        throw new Error(
          "snapshot: the viewport is not mounted to plot the result",
        );
      const values = viewport.plottedField(type);
      if (!values) throw new Error(`snapshot: the result carries no ${type}`);
      return values;
    };
    return {
      tess: {
        points: surface.points,
        triangles: surface.triangles,
        faceIds: surface.faceIds,
        bodyIds: surface.bodyIds,
      },
      nodes: st.nodes as StoreNode[],
      elements: st.elements as Snapshot["elements"],
      surfaceTriangles: (st.surfaceTriangles as Point[] | null) ?? [],
      surfaceFaceIds: (st.surfaceFaceIds as number[] | null) ?? [],
      properties: st.properties as Snapshot["properties"],
      materials: st.materials as Snapshot["materials"],
      bcGroups: st.bcGroups as Snapshot["bcGroups"],
      loadGroups: st.loadGroups as Snapshot["loadGroups"],
      tieGroups: st.tieGroups as Snapshot["tieGroups"],
      contactGroups: groups,
      contactForces,
      elementOrder: st.elementOrder as number,
      planeEdges:
        (st.planeMesh as { edges: PlaneEdge[] } | null)?.edges ?? null,
      displacements: result ? Array.from(result.displacements) : null,
      nodalVonMises: result?.vonMises ? plotted("Von Mises stress") : null,
    };
  });
}

// ── Faces named by a point ────────────────────────────────────────────────────

const sub = (a: Point, b: Point): Point => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Point) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: Point, s: number): Point => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: Point, b: Point): Point => [
  a[0] + b[0],
  a[1] + b[1],
  a[2] + b[2],
];
const unit = (a: Point): Point => scale(a, 1 / norm(a));

// Closest point to `p` on triangle abc (Ericson, Real-Time Collision Detection 5.1.5).
function closestOnTriangle(p: Point, a: Point, b: Point, c: Point): Point {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, scale(ab, d1 / (d1 - d3)));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
    return add(b, scale(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const denom = 1 / (va + vb + vc);
  return add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)));
}

function modelSize(points: Point[]): number {
  const lo: Point = [Infinity, Infinity, Infinity];
  const hi: Point = [-Infinity, -Infinity, -Infinity];
  for (const p of points)
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[k]);
      hi[k] = Math.max(hi[k], p[k]);
    }
  return norm(sub(hi, lo));
}

export interface ResolvedFace {
  cadFaceId: number;
  // Unit normal of the display triangle the point lies on (winding order, so
  // its sign is not trusted — the picker tries both sides).
  normal: Point;
}

// What finding a face to click needs from the store: the CAD tessellation, the
// mesh's CAD faces and the properties. A snapshot carries the whole mesh too,
// seconds of serialising on a large model for every face a recipe clicks.
type FaceLookup = Pick<Snapshot, "tess" | "surfaceFaceIds" | "properties"> & {
  hasShellElements: boolean;
  // Shell or 2D elements: a mesh with a rim, where a face can be picked as
  // an Edge (pickGeometryFor). Without them no snapshot is needed to tell.
  hasRimElements: boolean;
};

function faceLookup(page: Page): Promise<FaceLookup> {
  return page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: { getState(): Record<string, unknown> };
      }
    ).__kofemStore.getState();
    const surface = st.stepSurface as {
      points: Point[];
      triangles: Point[];
      faceIds?: number[];
      bodyIds?: number[];
    } | null;
    if (!surface || !surface.faceIds || !surface.bodyIds)
      throw new Error(
        "faceLookup: no CAD geometry with face and body ids is loaded",
      );
    return {
      tess: {
        points: surface.points,
        triangles: surface.triangles,
        faceIds: surface.faceIds,
        bodyIds: surface.bodyIds,
      },
      surfaceFaceIds: (st.surfaceFaceIds as number[] | null) ?? [],
      properties: st.properties as Snapshot["properties"],
      hasShellElements: (st.elements as { type: string }[]).some(
        (e) => e.type === "CTRIA3",
      ),
      hasRimElements: (st.elements as { type: string }[]).some(
        (e) => e.type === "CTRIA3" || e.type === "CPLANE3",
      ),
    };
  });
}

// The CAD face whose display tessellation contains `at`: exactly one face within
// the tessellation's chordal deflection (DEFLECTION_RELATIVE · model size), as
// the contract's resolveFaceAt (and the node-side build) resolve it, so a point
// on the true surface of a curved face resolves where the facets cut inside it.
// Faces more than half the deflection farther than the nearest do not count:
// the facets of a curved face beside a narrow one (a 40 mm rim on a 10 m shell).
export function resolveFace(
  snap: Pick<Snapshot, "tess">,
  at: Point,
): ResolvedFace {
  const { points, triangles, faceIds } = snap.tess;
  const tol = DEFLECTION_RELATIVE * modelSize(points);
  const hits = new Map<number, { dist: number; normal: Point }>();
  let nearest = Infinity;
  triangles.forEach((tri, t) => {
    const [a, b, c] = tri.map((i) => points[i]) as [Point, Point, Point];
    const dist = norm(sub(closestOnTriangle(at, a, b, c), at));
    nearest = Math.min(nearest, dist);
    const prev = hits.get(faceIds[t]);
    if (dist <= tol && (prev === undefined || dist < prev.dist))
      hits.set(faceIds[t], { dist, normal: unit(cross(sub(b, a), sub(c, a))) });
  });
  for (const [face, { dist }] of hits)
    if (dist > nearest + tol / 2) hits.delete(face);
  if (hits.size !== 1) {
    const found =
      hits.size === 0
        ? `found none (nearest display triangle is ${nearest.toExponential(3)} mm away)`
        : `found faces ${[...hits.keys()].join(", ")} (the point lies on an edge between them)`;
    throw new Error(
      `face at [${at.join(", ")}]: expected exactly one CAD face within ${tol.toExponential(2)} mm, ${found}`,
    );
  }
  const [[cadFaceId, { normal }]] = [...hits.entries()];
  return { cadFaceId, normal };
}

// Mesh node indices (into snap.nodes) on the given CAD faces.
function nodesOfFaces(snap: Snapshot, cadFaceIds: number[]): number[] {
  const index = new Map(snap.nodes.map((n, i) => [n.id, i]));
  const wanted = new Set(cadFaceIds);
  const out = new Set<number>();
  snap.surfaceTriangles.forEach((tri, t) => {
    if (!wanted.has(snap.surfaceFaceIds[t])) return;
    for (const id of tri) {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(`surface triangle ${t} names unknown node ${id}`);
      out.add(i);
    }
  });
  if (out.size === 0)
    throw new Error(
      `the mesh has no surface nodes on CAD face(s) ${cadFaceIds.join(", ")}`,
    );
  return [...out].sort((a, b) => a - b);
}

// The CAD faces the shell idealisation collapsed onto the mesh's rim, or that a
// 2D section meets in its edges — what the app's edge pick selects whole
// (src/lib/shellRim.ts, the app's own code).
function snapshotRim(snap: Snapshot): ShellRim {
  if (snap.planeEdges)
    return modelShellRim(
      {
        nodes: snap.nodes,
        elements: snap.elements,
        surfaceTriangles: snap.surfaceTriangles,
        surfaceFaceIds: snap.surfaceFaceIds,
        planeEdges: snap.planeEdges,
      },
      snap.tess,
    );
  return shellRimFaces(
    {
      nodes: snap.nodes,
      elements: snap.elements,
      surfaceTriangles: snap.surfaceTriangles,
      surfaceFaceIds: snap.surfaceFaceIds,
    },
    snap.tess,
  );
}

// ── Picking a face by clicking it ─────────────────────────────────────────────

type PickTarget = "split" | "boundary" | "faceSize";

function pickedFaceIds(page: Page, target: PickTarget): Promise<number[]> {
  return page.evaluate((tgt) => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            splitFaceIds: number[];
            faceSizePickIds: number[];
            pendingFaces: { cadFaceId?: number }[];
            selectedFace: { cadFaceId?: number } | null;
          };
        };
      }
    ).__kofemStore.getState();
    if (tgt === "split") return [...st.splitFaceIds];
    if (tgt === "faceSize") return [...st.faceSizePickIds];
    const faces = st.selectedFace
      ? [...st.pendingFaces, st.selectedFace]
      : st.pendingFaces;
    // -1 marks a selection with no CAD face behind it (not a whole-face pick).
    return faces.map((f) => (f.cadFaceId === undefined ? -1 : f.cadFaceId));
  }, target);
}

// Where `point` lands on screen, if that pixel shows the viewport canvas (not
// a panel or overlay on top of it).
function canvasPixel(
  page: Page,
  point: Point,
): Promise<{ x: number; y: number } | null> {
  return page.evaluate((p) => {
    const view = (
      window as unknown as {
        __kofemViewport?: {
          project(p: Point): { x: number; y: number } | null;
        };
      }
    ).__kofemViewport;
    if (!view) throw new Error("the viewport test hooks are not mounted");
    const screen = view.project(p);
    if (!screen) return null;
    const hit = document.elementFromPoint(screen.x, screen.y);
    return hit instanceof HTMLCanvasElement ? screen : null;
  }, point);
}

// View directions to try, best first: square onto the face from either side
// (the triangle normal's sign is not trusted), then increasingly oblique ones.
// A small skew keeps the camera off the orbit controls' up axis.
function viewDirections(normal: Point): Point[] {
  const skew: Point = [0.21, 0.17, 0.13];
  const out: Point[] = [];
  for (const side of [1, -1]) {
    const n = scale(normal, side);
    out.push(unit(add(n, skew)));
    for (const tilt of [0.6, 1.2]) {
      // two perpendiculars to n
      const helper: Point = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const e1 = unit(cross(n, helper));
      const e2 = cross(n, e1);
      for (const [u, v] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ])
        out.push(unit(add(add(n, scale(e1, tilt * u)), scale(e2, tilt * v))));
    }
  }
  // Then the whole sphere (a Fibonacci spiral): a face inside a bore or behind
  // a flange shows only through an opening, at an angle far from its normal.
  const count = 64;
  for (let i = 0; i < count; i++) {
    const height = 1 - (2 * (i + 0.5)) / count;
    const ring = Math.sqrt(1 - height * height);
    const phi = i * Math.PI * (3 - Math.sqrt(5));
    out.push(
      unit(
        add([ring * Math.cos(phi), height, ring * Math.sin(phi)], [0, 0, 1e-3]),
      ),
    );
  }
  return out;
}

// Click the face `at` lies on so it joins the current pick (split tool or
// support/load panel). The camera turns to look at it from its normal side; a
// click that lands on another face is clicked again to take that face back out.
async function clickFace(
  page: Page,
  at: Point,
  target: PickTarget,
): Promise<number> {
  const snap = await faceLookup(page);
  const face = resolveFace(snap, at);
  // A support or load is picked on the mesh. A shell body's mesh is its
  // mid-surface: a face through the wall thickness (a plate's edge face) is
  // not in it but collapsed to its rim, picked as an Edge (clickRimFace).
  // A Beam body's end face is in no solid mesh: a pick on it is its end node.
  const beamEnd = snap.properties.some(
    (p) =>
      p.beamBody?.startFace === face.cadFaceId ||
      p.beamBody?.endFace === face.cadFaceId,
  );
  if (
    target === "boundary" &&
    !beamEnd &&
    !snap.surfaceFaceIds.includes(face.cadFaceId)
  ) {
    const shellNote = snap.hasShellElements
      ? ", and it is not on the rim of the shell mid-surface either"
      : "";
    throw new MissingUiCapability(
      `pick the face at [${at.join(", ")}] (CAD face ${face.cadFaceId}) for a support or load`,
      `the mesh has no element on that CAD face (mesh faces: ${[...new Set(snap.surfaceFaceIds)].join(", ")})${shellNote}`,
    );
  }
  const before = await pickedFaceIds(page, target);
  if (before.includes(face.cadFaceId))
    throw new Error(
      `face at [${at.join(", ")}] (CAD face ${face.cadFaceId}) is already in the pick — the recipe names it twice`,
    );
  const tried: string[] = [];
  for (const dir of viewDirections(face.normal)) {
    await lookFrom(page, dir);
    const screen = await canvasPixel(page, at);
    if (!screen) {
      tried.push(
        `[${dir.map((v) => v.toFixed(2))}]: off-canvas or covered by a panel`,
      );
      continue;
    }
    await clickViewportAt(page, screen.x, screen.y);
    const after = await pickedFaceIds(page, target);
    if (after.includes(face.cadFaceId)) {
      expect(after.length, "one click adds exactly one face").toBe(
        before.length + 1,
      );
      if (tried.length > 0)
        console.log(
          `[recipe] face at [${at.join(", ")}] picked from view direction #${tried.length + 1} [${dir.map((v) => v.toFixed(2))}]`,
        );
      return face.cadFaceId;
    }
    const got = after.filter((id) => !before.includes(id));
    tried.push(
      `[${dir.map((v) => v.toFixed(2))}]: picked ${got.length ? `face ${got.join(", ")}` : "nothing"}`,
    );
    if (after.join() !== before.join()) {
      // Take the wrong face back out with its × in the pick list (a second
      // click on the same pixel is not reliably a toggle).
      if (target === "split" || target === "faceSize")
        for (const id of got)
          await page
            .getByTestId(
              target === "split" ? `split-face-${id}` : `face-size-pick-${id}`,
            )
            .getByTitle("Remove face")
            .click();
      // The new pick is the list's last row; in a new-group pick the list is
      // the only one with remove buttons on screen.
      else await page.getByTitle("Remove face", { exact: true }).last().click();
      expect(await pickedFaceIds(page, target)).toEqual(before);
    }
  }
  throw new MissingUiCapability(
    `click the face at [${at.join(", ")}] (CAD face ${face.cadFaceId})`,
    `no camera direction shows it unobstructed — tried ${tried.length}, e.g. ${tried.slice(0, 6).join("; ")}`,
  );
}

// Click the shell next to the edge a wall face collapsed to, in Edge pick mode,
// so the app selects that face's whole rim. The click lands on the facet that
// owns the rim edge nearest `at`, at its centroid, seen square onto the shell.
async function clickRimFace(page: Page, at: Point): Promise<number> {
  const snap = await snapshot(page);
  const face = resolveFace(snap, at);
  const rim = snapshotRim(snap);
  const rimNodes = rim.nodesByFace.get(face.cadFaceId);
  if (!rimNodes)
    throw new Error(
      `face at [${at.join(", ")}] (CAD face ${face.cadFaceId}) is not on the rim of the shell mid-surface or an edge of the 2D section`,
    );
  const index = new Map(snap.nodes.map((n, i) => [n.id, i]));
  const pos = (id: number): Point => {
    const i = index.get(id);
    if (i === undefined) throw new Error(`rim node ${id} is not in the mesh`);
    const n = snap.nodes[i];
    return [n.x, n.y, n.z];
  };
  // The rim edge of this face nearest `at`, and the facet that owns it.
  let best: { facet: number[]; dist: number } | null = null;
  for (const el of snap.elements) {
    if (el.type !== "CTRIA3" && el.type !== "CPLANE3") continue;
    for (let k = 0; k < 3; k++) {
      const [na, nb] = [el.nodeIds[k], el.nodeIds[(k + 1) % 3]];
      const key = na < nb ? `${na},${nb}` : `${nb},${na}`;
      if (rim.faceOfEdge.get(key) !== face.cadFaceId) continue;
      const mid = scale(add(pos(na), pos(nb)), 0.5);
      const dist = norm(sub(mid, at));
      if (!best || dist < best.dist) best = { facet: el.nodeIds, dist };
    }
  }
  if (!best)
    throw new Error(`CAD face ${face.cadFaceId} has no rim edge on the shell`);
  const [pa, pb, pc] = best.facet.map(pos);
  const centroid = scale(add(add(pa, pb), pc), 1 / 3);
  const normal = unit(cross(sub(pb, pa), sub(pc, pa)));
  const before = await pickedFaceIds(page, "boundary");
  if (before.includes(face.cadFaceId))
    throw new Error(
      `face at [${at.join(", ")}] (CAD face ${face.cadFaceId}) is already in the pick — the recipe names it twice`,
    );
  const tried: string[] = [];
  for (const dir of viewDirections(normal).slice(0, 18)) {
    await lookFrom(page, dir);
    const screen = await canvasPixel(page, centroid);
    if (!screen) {
      tried.push(`[${dir.map((v) => v.toFixed(2))}]: off-canvas`);
      continue;
    }
    await clickViewportAt(page, screen.x, screen.y);
    const after = await pickedFaceIds(page, "boundary");
    if (after.includes(face.cadFaceId)) {
      expect(after.length, "one click adds exactly one edge").toBe(
        before.length + 1,
      );
      return face.cadFaceId;
    }
    tried.push(
      `[${dir.map((v) => v.toFixed(2))}]: picked ${after.filter((id) => !before.includes(id)).join(", ") || "nothing"}`,
    );
    if (after.join() !== before.join()) {
      await page.getByTitle("Remove face", { exact: true }).last().click();
      expect(await pickedFaceIds(page, "boundary")).toEqual(before);
    }
  }
  throw new MissingUiCapability(
    `pick the edge CAD face ${face.cadFaceId} collapsed to`,
    `no click next to it selected it — ${tried.slice(0, 6).join("; ")}`,
  );
}

// Whether a support's or load's faces are picked as Faces (on the mesh
// surface) or as Edges (collapsed to the shell's rim): one or the other, as
// the panel's pick mode is.
async function pickGeometryFor(
  page: Page,
  faces: FaceRef[],
  what: string,
): Promise<"face" | "edge"> {
  if (!(await faceLookup(page)).hasRimElements) return "face";
  const snap = await snapshot(page);
  const rim = snapshotRim(snap);
  const onRim = faces.map((f) =>
    rim.nodesByFace.has(resolveFace(snap, f.at).cadFaceId),
  );
  if (onRim.every((v) => v)) return "edge";
  if (onRim.some((v) => v))
    throw new MissingUiCapability(
      `pick both faces and edges for ${what}`,
      "the panel picks Faces or Edges in one selection, not both",
    );
  return "face";
}

// Pick a support's or load's faces in the open panel.
async function pickBoundary(
  page: Page,
  faces: FaceRef[],
  what: string,
): Promise<void> {
  const geometry = await pickGeometryFor(page, faces, what);
  if (geometry === "edge") {
    await page.getByTestId("pick-geometry-edge").click();
    for (const face of faces) await clickRimFace(page, face.at);
  } else for (const face of faces) await clickFace(page, face.at, "boundary");
}

// ── The steps ─────────────────────────────────────────────────────────────────

const AXIS_NAMES = ["x", "y", "z"] as const;

// The split tool cuts with a plane normal to x, y or z.
function splitAxis(normal: Point): Axis {
  const len = norm(normal);
  const axis = [0, 1, 2].find(
    (k) => Math.abs(Math.abs(normal[k]) - len) <= 1e-12 * len,
  );
  if (axis === undefined)
    throw new MissingUiCapability(
      `split with the plane normal [${normal.join(", ")}]`,
      "the split tool only cuts with planes x = c, y = c or z = c",
    );
  return axis as Axis;
}

export interface Counts {
  faces: number;
  bodies: number;
  edits: number;
}

export async function applySplit(page: Page, split: Split): Promise<void> {
  const axis = splitAxis(split.normal);
  const before = await geometryCounts(page);
  // The regions of one body are cut together by the body's split, so a body
  // a split already cut into regions is still the one body a "bodies" split
  // needs.
  const bodies = new Set(
    (await snapshot(page)).properties.map((p) => p.body ?? p.id),
  ).size;
  if (split.mode === "bodies" && bodies !== 1)
    throw new Error(
      `a "bodies" split of a ${bodies}-body model needs the body it cuts — the recipe contract does not name one`,
    );
  await openTree(page, "split");
  await page.getByTestId("split-open").click();
  await page.getByTestId(`split-mode-${split.mode}`).click();
  await page.getByTestId("split-axis").selectOption(AXIS_NAMES[axis]);
  await page.getByTestId("split-position").fill(String(split.origin[axis]));
  if (split.mode === "faces") {
    if (!split.faces) throw new Error("a faces split names its faces");
    for (const face of split.faces) await clickFace(page, face.at, "split");
    await expect(page.locator('[data-testid^="split-face-"]')).toHaveCount(
      split.faces.length,
    );
  }
  await page.getByTestId("split-apply").click();
  await expect
    .poll(async () => (await geometryCounts(page)).edits)
    .toBe(before.edits + 1);
  const splitError = page.getByTestId("split-error");
  if (await splitError.isVisible())
    throw new Error(`split failed: ${await splitError.textContent()}`);
  // A split that makes a body regions shows the regioned body in place of
  // the split dialog; any other leaves the dialog open, to close.
  const close = page.getByRole("button", { name: "Close", exact: true });
  await expect(close.or(page.getByTestId("split-open")).first()).toBeVisible();
  if (await close.isVisible()) await close.click();
}

// CAD bodies (not the shell sections a mesh derives).
async function cadBodyIds(page: Page): Promise<number[]> {
  return (await faceLookup(page)).properties
    .filter((p) => p.sourceBodyId === undefined)
    .map((p) => p.id);
}

// The CAD body a face is on: what a user opens in the tree after seeing the
// face in the view.
function cadBodyOfFace(snap: Pick<Snapshot, "tess">, at: Point): number {
  const { cadFaceId } = resolveFace(snap, at);
  const triangle = snap.tess.faceIds.indexOf(cadFaceId);
  if (triangle < 0) throw new Error(`CAD face ${cadFaceId} has no triangle`);
  return snap.tess.bodyIds[triangle];
}

export async function chooseElementType(
  page: Page,
  discretization: Discretization,
): Promise<void> {
  if (discretization.kind === "mixed") {
    const snap = await faceLookup(page);
    const ids = await cadBodyIds(page);
    const named = discretization.bodies.map((b) =>
      cadBodyOfFace(snap, b.body.at),
    );
    for (const id of ids)
      if (!named.includes(id))
        throw new Error(`the recipe gives Body ${id} no element type`);
    for (const [k, entry] of discretization.bodies.entries()) {
      await openBody(page, named[k]);
      const select = page.getByTestId(`body-type-${named[k]}`);
      await select.selectOption(entry.kind);
      // Beam is taken once the engine has checked the region (BeamChoice).
      await expect(select).toHaveValue(entry.kind);
    }
    return;
  }
  for (const id of await cadBodyIds(page)) {
    await openBody(page, id);
    await page.getByTestId(`body-type-${id}`).selectOption(discretization.kind);
    if (isPlaneKind(discretization))
      await setPlaneBasis(page, id, discretization);
  }
}

// The basis prompt of a 2D body (KOF-522): pick the flat face, or place the
// cut plane by its axis and offset and apply it; then the thickness or depth
// the prompt prefilled from the part, retyped when the recipe's differs.
async function setPlaneBasis(
  page: Page,
  id: number,
  d: PlaneDiscretizationStep,
): Promise<void> {
  await expect(page.getByTestId("plane-basis-prompt")).toBeVisible();
  if (d.basis.kind === "face") {
    await page.getByTestId("plane-basis-pick-face").click();
    await clickBasisFace(page, id, d.basis.at);
  } else {
    const { normal, offset } = d.basis;
    await page.getByTestId("plane-basis-cut").click();
    await page
      .getByTestId("plane-cut-normal")
      .selectOption(AXIS_NAMES[splitAxis(normal)]);
    await page.getByTestId("plane-cut-offset-value").fill(String(offset));
    await page.getByTestId("plane-cut-apply").click();
    await expect
      .poll(async () => (await bodyBasis(page, id))?.kind ?? null)
      .toBe("plane");
  }
  const thickness = page.getByTestId(`body-plane-thickness-${id}`);
  if (Number(await thickness.inputValue()) !== d.thickness)
    await thickness.fill(String(d.thickness));
  await expect(thickness).toHaveValue(String(d.thickness));
}

function bodyBasis(
  page: Page,
  id: number,
): Promise<{ kind: string; face?: number } | null> {
  return page.evaluate((bodyId) => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            properties: {
              id: number;
              planeBasis?: { basis: { kind: string; face?: number } };
            }[];
          };
        };
      }
    ).__kofemStore.getState();
    return (
      st.properties.find((p) => p.id === bodyId)?.planeBasis?.basis ?? null
    );
  }, id);
}

// Click the face `at` lies on while the basis prompt waits for a face, and
// wait until the prompt has measured it: square onto the face first, then
// the oblique directions clickFace tries.
async function clickBasisFace(
  page: Page,
  id: number,
  at: Point,
): Promise<void> {
  const face = resolveFace(await faceLookup(page), at);
  const tried: string[] = [];
  for (const dir of viewDirections(face.normal)) {
    await lookFrom(page, dir);
    const screen = await canvasPixel(page, at);
    if (!screen) {
      tried.push(`[${dir.map((v) => v.toFixed(2))}]: off-canvas`);
      continue;
    }
    await clickViewportAt(page, screen.x, screen.y);
    const error = page.getByTestId("plane-basis-error");
    await expect
      .poll(
        async () =>
          (await bodyBasis(page, id)) !== null || (await error.isVisible()),
      )
      .toBe(true);
    const basis = await bodyBasis(page, id);
    if (basis?.kind === "face" && basis.face === face.cadFaceId) return;
    if (basis !== null)
      throw new Error(
        `the basis prompt measured face ${basis.face}, not the face at [${at.join(", ")}] (CAD face ${face.cadFaceId})`,
      );
    tried.push(
      `[${dir.map((v) => v.toFixed(2))}]: ${await error.textContent()}`,
    );
  }
  throw new MissingUiCapability(
    `pick the face at [${at.join(", ")}] (CAD face ${face.cadFaceId}) as the 2D basis`,
    `no click selected it — ${tried.slice(0, 6).join("; ")}`,
  );
}

// The floor Netgen refines curvature to: the recipe's, or max / 10 when it
// sets none (the worker's own default and what the node-side build passes,
// pipeline.mjs minSizeOf).
const minElementSizeOf = (mesh: MeshStep): number =>
  mesh.minElementSize ?? mesh.maxElementSize / 10;

export async function meshIt(
  page: Page,
  entry: MeshEntry,
  mesh: MeshStep,
): Promise<void> {
  await openTree(page, entry);
  // Face sizes (KOF-394) as refinements (KOF-517): + Add refinement, pick the
  // faces, type the size, Save.
  for (const local of mesh.localSizes ?? []) {
    await page.getByTestId("mesh-refinement-add").click();
    for (const face of local.faces) await clickFace(page, face.at, "faceSize");
    await page.getByTestId("refinement-size").fill(String(local.size));
    await page.getByTestId("refinement-save").click();
    await expect(page.getByTestId("mesh-refinement-add")).toBeVisible();
  }
  await page.getByTestId("max-element-size").fill(String(mesh.maxElementSize));
  // The import suggests its own minimum, so the recipe's is typed like the max.
  await page
    .getByTestId("min-element-size")
    .fill(String(minElementSizeOf(mesh)));
  await page.getByTestId(`element-order-${mesh.order}`).click();
  await page.getByTestId("mesh-generate").click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const st = (
          window as unknown as {
            __kofemStore: {
              getState(): {
                activeRun: { kind: string } | null;
                nodes: unknown[];
              };
            };
          }
        ).__kofemStore.getState();
        return st.activeRun?.kind !== "mesh" && st.nodes.length > 0;
      }),
    )
    .toBe(true);
  const meshError = page.getByTestId("meshing-error");
  if (await meshError.isVisible())
    throw new Error(`meshing failed: ${await meshError.textContent()}`);
}

type ShellBodyType = Extract<BodyType, { kind: "shell" }>;
const isShellBody = (body: BodyType): body is ShellBodyType =>
  body.kind === "shell";

type StoreProperty = Snapshot["properties"][number];
// A shell section a mesh derived from a CAD body.
const isShellSection = (
  p: StoreProperty,
): p is StoreProperty & { sourceBodyId: number } =>
  p.sourceBodyId !== undefined;

// The app derives a shell's thickness from the wall it idealises; there is no
// thickness to type. The recipe's thickness is checked against what it measured.
async function checkShellThickness(
  page: Page,
  discretization: Discretization,
): Promise<void> {
  if (discretization.kind !== "shell" && discretization.kind !== "mixed")
    return;
  const shellBodies =
    discretization.kind === "mixed"
      ? discretization.bodies.filter(isShellBody)
      : [];
  if (discretization.kind === "mixed" && shellBodies.length === 0) return;
  const snap = await faceLookup(page);
  // The thickness the recipe gives the body a shell section came from.
  const thicknessOf = (sourceBodyId: number): number => {
    if (discretization.kind === "shell") return discretization.thickness;
    const entry = shellBodies.find(
      (b) => cadBodyOfFace(snap, b.body.at) === sourceBodyId,
    );
    if (entry === undefined)
      throw new Error(
        `the mesh made a shell section of Body ${sourceBodyId}, which the recipe does not mark Shell`,
      );
    return entry.thickness;
  };
  const sections = snap.properties.filter(isShellSection);
  if (sections.length === 0)
    throw new Error(
      "the body is marked Shell but the mesh made no shell section",
    );
  for (const s of sections) {
    const thickness = thicknessOf(s.sourceBodyId);
    if (
      s.thickness === undefined ||
      // A curved wall is measured on its faceted surface, to 5e-4 of t (as
      // examples/validation/lib/pipeline.mjs checks it).
      Math.abs(s.thickness - thickness) > 5e-4 * thickness
    )
      throw new MissingUiCapability(
        `give the shell a thickness of ${thickness} mm`,
        `the app measures the wall instead (got ${s.thickness} mm) and has no thickness input`,
      );
  }
}

// The model's materials. Read on their own: a snapshot would serialise the
// whole mesh to read them.
function storeMaterials(page: Page): Promise<Snapshot["materials"]> {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { materials: Snapshot["materials"] } };
        }
      ).__kofemStore.getState().materials,
  );
}

async function createMaterial(page: Page, material: Material): Promise<number> {
  const before = (await storeMaterials(page)).map((m) => m.id);
  await addMaterial(page);
  const field = (label: string) =>
    page.getByText(label, { exact: true }).locator("..").locator("input");
  await field("Name").fill(material.name);
  await field("E (MPa)").fill(String(material.young));
  await field("ν").fill(String(material.poisson));
  await field("ρ (t/mm³)").fill(String(material.density));
  if (material.expansion !== undefined)
    await page
      .getByTestId("material-expansion")
      .fill(String(material.expansion));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const materials = await storeMaterials(page);
  const created = materials.filter((m) => !before.includes(m.id));
  expect(created, "Save creates one material").toHaveLength(1);
  expect(created[0]).toMatchObject({
    young: material.young,
    poisson: material.poisson,
    ...(material.expansion === undefined
      ? {}
      : { expansion: material.expansion }),
  });
  return created[0].id;
}

async function assignMaterial(
  page: Page,
  solid: number,
  materialId: number,
): Promise<void> {
  await openBody(page, solid);
  await page
    .getByTestId(`body-material-${solid}`)
    .selectOption(String(materialId));
}

async function setMaterials(page: Page, recipe: Recipe): Promise<void> {
  const shared = await createMaterial(page, recipe.material);
  for (const id of await cadBodyIds(page))
    await assignMaterial(page, id, shared);
  for (const entry of recipe.regionMaterials ?? []) {
    const solid = cadBodyOfFace(await faceLookup(page), entry.region.at);
    await assignMaterial(
      page,
      solid,
      await createMaterial(page, entry.material),
    );
  }
}

// Boundary conditions → + Add → Temperature change: the formula typed and
// applied; the store must then hold it as typed.
async function addTemperature(
  page: Page,
  temperature: { formula: string },
): Promise<void> {
  await addBoundary(page, "temperature");
  await page.getByTestId("temperature-formula").fill(temperature.formula);
  await expect(page.getByTestId("temperature-apply")).toBeEnabled();
  await page.getByTestId("temperature-apply").click();
  const stored = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { temperature: unknown } };
        }
      ).__kofemStore.getState().temperature,
  );
  expect(stored).toEqual({ formula: temperature.formula });
}

const DOF_LABELS = ["Ux", "Uy", "Uz", "Rx", "Ry", "Rz"];

async function addSupport(page: Page, support: Support): Promise<void> {
  await addBoundary(page, "bc");
  await pickBoundary(page, support.faces, `"${support.name}"`);
  for (let dof = 0; dof < DOF_LABELS.length; dof++) {
    const box = page.getByLabel(DOF_LABELS[dof], { exact: true });
    const wanted = support.dofs.includes(dof);
    if ((await box.count()) === 0) {
      if (wanted)
        throw new MissingUiCapability(
          `fix ${DOF_LABELS[dof]} on "${support.name}"`,
          "rotations are offered only on shell models and reference points",
        );
      continue;
    }
    if ((await box.isChecked()) !== wanted) await box.click();
    if (wanted)
      await page
        .getByRole("textbox", { name: `${DOF_LABELS[dof]} value` })
        .fill(String(support.value));
  }
  await page.getByRole("button", { name: "Apply support" }).click();
  await expect(page.getByTestId("panel-title")).toHaveText(/^Support \d+$/);
  await nameGroup(page, support.name);
}

// Give the group just applied the recipe's name, in its panel's Name field, as
// the example page names it.
async function nameGroup(page: Page, name: string): Promise<void> {
  await page.getByTestId("group-name").fill(name);
  await expect(page.getByTestId("panel-title")).toHaveText(name);
}

const VECTOR_LABELS = {
  force: ["Fx (N)", "Fy (N)", "Fz (N)"],
  moment: ["Mx (N·mm)", "My (N·mm)", "Mz (N·mm)"],
};

function loadVector(load: Load): Point {
  if (load.kind === "force") {
    if (!load.components) throw new Error(`"${load.name}": no components`);
    return load.components;
  }
  if (load.axis === undefined || load.value === undefined)
    throw new Error(`"${load.name}": a moment needs axis and value`);
  const vec: Point = [0, 0, 0];
  vec[load.axis] = load.value;
  return vec;
}

async function addLoad(page: Page, load: Load): Promise<void> {
  await addBoundary(page, "load");
  await pickBoundary(page, load.faces, `"${load.name}"`);
  await page.getByRole("combobox", { name: "Type" }).selectOption(load.kind);
  const input = (label: string) =>
    page.getByText(label, { exact: true }).locator("..").locator("input");
  if (load.kind === "pressure") {
    if (load.value === undefined)
      throw new Error(`"${load.name}": a pressure needs a value`);
    await input("Pressure (MPa)").fill(String(load.value));
  } else {
    const vec = loadVector(load);
    for (let k = 0; k < 3; k++)
      await input(VECTOR_LABELS[load.kind][k]).fill(String(vec[k]));
  }
  await page.getByRole("button", { name: "Apply Load" }).click();
  await expect(page.getByTestId("panel-title")).toHaveText(/^Load \d+$/);
  await nameGroup(page, load.name);
}

// The CAD body a face belongs to: the body of an element at one of its mesh
// nodes (a face bounds one body; touching bodies would share it). Looked up
// in the page, which holds the mesh.
async function bodyOfFace(page: Page, at: Point): Promise<number> {
  const { cadFaceId } = resolveFace(await faceLookup(page), at);
  return page.evaluate((face) => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            surfaceTriangles: number[][] | null;
            surfaceFaceIds: number[] | null;
            elements: { nodeIds: number[]; propertyId: number }[];
          };
        };
      }
    ).__kofemStore.getState();
    if (!st.surfaceTriangles || !st.surfaceFaceIds)
      throw new Error("the model has no mesh surface");
    const node = st.surfaceTriangles[st.surfaceFaceIds.indexOf(face)];
    if (!node) throw new Error(`CAD face ${face} has no mesh triangle`);
    const element = st.elements.find((e) => e.nodeIds.includes(node[0]));
    if (!element) throw new Error(`mesh node ${node[0]} is in no element`);
    return element.propertyId;
  }, cadFaceId);
}

// Show or hide bodies with their eye in the model tree, as a user does to see
// a face another body stands in front of.
async function setBodiesHidden(
  page: Page,
  bodies: number[],
  hidden: boolean,
): Promise<void> {
  for (const body of bodies) {
    const eye = page.getByTestId(`tree-eye-body-${body}`);
    if ((await eye.getAttribute("aria-pressed")) !== String(hidden))
      await eye.click();
    await expect(eye).toHaveAttribute("aria-pressed", String(hidden));
  }
}

// Pick one side of a tie: each face with every other body hidden, since the
// facing body stands right in front of it across the gap.
async function pickTieFaces(page: Page, faces: FaceRef[]): Promise<void> {
  const bodies = await cadBodyIds(page);
  for (const face of faces) {
    const own = await bodyOfFace(page, face.at);
    const others = bodies.filter((body) => body !== own);
    await setBodiesHidden(page, others, true);
    await clickFace(page, face.at, "boundary");
    await setBodiesHidden(page, others, false);
  }
}

async function addTie(page: Page, tie: Tie): Promise<void> {
  await addBoundary(page, "tie");
  await pickTieFaces(page, tie.facesA);
  await page.getByTestId("tie-side-b").click();
  await pickTieFaces(page, tie.facesB);
  await page.getByTestId("tie-method").selectOption(tie.method);
  await page.getByTestId("tie-extent").selectOption(tie.extent);
  if (tie.extent === "region") {
    if (tie.searchDistance === undefined)
      throw new Error(`"${tie.name}": a region tie needs a searchDistance`);
    await page.getByTestId("tie-distance").fill(String(tie.searchDistance));
  }
  await page.getByTestId("apply-tie").click();
  await expect(page.getByTestId("panel-title")).toHaveText(/^Tie \d+$/);
}

// Boundary conditions → + Add → Contact: side A's faces, then side B's, each
// clicked with the other body hidden; then its name and sliding.
async function addContact(page: Page, contact: Contact): Promise<void> {
  await addBoundary(page, "contact");
  await pickTieFaces(page, contact.facesA);
  await page.getByTestId("contact-side-b").click();
  await pickTieFaces(page, contact.facesB);
  await page.getByTestId("apply-contact").click();
  await expect(page.getByTestId("panel-title")).toHaveText(/^Contact \d+$/);
  await nameGroup(page, contact.name);
  if (contact.sliding === "finite")
    await page.locator('[data-testid^="contact-sliding-"]').check();
}

// Fill in a new coupling up to Apply. Each face is clicked with the other
// bodies hidden, as for a tie: a bore's or slot's face lies behind the bolt
// through it.
export async function fillCoupling(
  page: Page,
  coupling: CouplingStep,
): Promise<void> {
  await addBoundary(page, "coupling");
  await pickTieFaces(page, coupling.faces);
  await page.getByTestId("coupling-kind").selectOption(coupling.kind);
  await page
    .getByTestId("coupling-place-at")
    .selectOption({ label: coupling.placeAt });
}

async function addCoupling(page: Page, coupling: CouplingStep): Promise<void> {
  await fillCoupling(page, coupling);
  await page.getByTestId("apply-coupling").click();
  await expect(page.getByTestId("panel-title")).toHaveText(/^Coupling \d+$/);
}

async function solve(
  page: Page,
  largeDeformation?: { increments: number },
): Promise<void> {
  await openTree(page, "static");
  if (largeDeformation !== undefined) {
    await page.getByTestId("large-deformation").check();
    await page
      .getByTestId("load-increments")
      .fill(String(largeDeformation.increments));
  }
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  await awaitRun(page, /^Solver error:/, false, () =>
    page.evaluate(() => {
      const st = (
        window as unknown as {
          __kofemStore: {
            getState(): {
              activeRun: { kind: string } | null;
              result: unknown;
            };
          };
        }
      ).__kofemStore.getState();
      return st.activeRun === null && st.result !== null;
    }),
  );
}

// Waits until `done` holds, and fails with the panel's error as soon as one
// shows. A `long` run, the MBB beam's crisp design at 138 iterations, outlasts
// the pipeline project's expect budget.
async function awaitRun(
  page: Page,
  error: RegExp,
  long: boolean,
  done: () => Promise<boolean>,
): Promise<void> {
  const failed = page.getByText(error);
  const check = async (): Promise<boolean> => {
    if (await failed.isVisible())
      throw new Error((await failed.textContent()) as string);
    return done();
  };
  if (!long) {
    await expect.poll(check).toBe(true);
    return;
  }
  await expect
    // eslint-disable-next-line kofem/no-test-timeouts -- the long run named above is longer than any other wait of the pipeline project
    .poll(check, { timeout: 480_000 })
    .toBe(true);
}

// Studies → + Add → Optimization: SIMP, minimum compliance, the recipe's
// settings typed into the Optimize panel, then Run optimization. The store's
// settings must then read exactly as typed.
async function optimize(page: Page, step: OptimizeStep): Promise<void> {
  await openTree(page, "topopt");
  await page.getByRole("button", { name: "SIMP", exact: true }).click();
  await page
    .getByRole("button", { name: "Min compliance", exact: true })
    .click();
  const stress = page.getByTestId("topopt-stress-constraint");
  if (await stress.isChecked()) await stress.click();
  await page.getByTestId("topopt-projection").setChecked(step.projection);
  await page
    .getByTestId("topopt-keep-loads-and-supports")
    .setChecked(step.keepLoadsAndSupportsSolid);
  const fields: [string, number][] = [
    ["Volume fraction", step.volumeFraction],
    ["Penalty p", step.penalty],
    ["Filter radius", step.filterRadius],
  ];
  for (const [label, value] of fields)
    await page.getByLabel(label, { exact: true }).fill(String(value));
  await page.getByRole("button", { name: "Advanced" }).click();
  const advanced: [string, number][] = [
    ["Move limit", step.moveLimit],
    ["Max iters", step.maxIterations],
    ["Tolerance", step.tolerance],
  ];
  for (const [label, value] of advanced)
    await page.getByLabel(label, { exact: true }).fill(String(value));
  const typed = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: { getState(): { topOpt: Record<string, unknown> } };
        }
      ).__kofemStore.getState().topOpt,
  );
  expect(typed).toMatchObject({
    method: "simp",
    objective: step.objective,
    stressConstraint: false,
    volumeFraction: String(step.volumeFraction),
    penalty: String(step.penalty),
    filterRadius: String(step.filterRadius),
    moveLimit: String(step.moveLimit),
    maxIterations: String(step.maxIterations),
    tolerance: String(step.tolerance),
    projection: step.projection,
    keepLoadsAndSupportsSolid: step.keepLoadsAndSupportsSolid,
  });
  const run = page.getByRole("button", { name: /Run optimization/ });
  await expect(run).toBeEnabled();
  await run.click();
  await awaitRun(
    page,
    /^Optimization error:/,
    true,
    async () =>
      (await page.getByTestId("topopt-final-compliance").count()) === 1,
  );
}

// The final compliance the Results panel's run summary shows after an
// optimization (its unrounded data-value), checked against the run's history
// in the store.
export async function readFinalCompliance(page: Page): Promise<number> {
  const shown = page.getByTestId("topopt-final-compliance");
  const value = Number(await shown.getAttribute("data-value"));
  const last = await page.evaluate(() => {
    const result = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            densityResult: {
              history: { compliance: number; max_change: number }[];
            } | null;
          };
        };
      }
    ).__kofemStore.getState().densityResult;
    return result ? result.history[result.history.length - 1] : null;
  });
  if (!last) throw new Error("the Results panel shows no optimization result");
  expect(value, "the panel shows the last iteration's compliance").toBe(
    last.compliance,
  );
  await expect(shown).toHaveText(
    `${last.compliance.toExponential(3)} ${COMPLIANCE_UNIT}`,
  );
  return value;
}

export interface BuildReport {
  // Geometry after the import and after each split.
  counts: Counts[];
  // Seconds per stage.
  seconds: Record<string, number>;
}

// Perform every step of the recipe through the UI, then run the static solve,
// or the optimization of a recipe with an optimize step.
export async function buildByHand(
  page: Page,
  recipe: BuildSteps,
): Promise<BuildReport> {
  const seconds: Record<string, number> = {};
  let mark = Date.now();
  const lap = (stage: string) => {
    const now = Date.now();
    seconds[stage] = (now - mark) / 1000;
    mark = now;
  };

  await importStepText(page, recipe.step());
  const counts = [await geometryCounts(page)];
  lap("import");
  for (const split of recipe.splits) {
    await applySplit(page, split);
    counts.push(await geometryCounts(page));
  }
  lap("splits");
  await chooseElementType(page, recipe.discretization);
  await meshIt(page, "add-mesh", recipe.mesh);
  await checkShellThickness(page, recipe.discretization);
  lap("mesh");
  await setMaterials(page, recipe);
  for (const support of recipe.supports) await addSupport(page, support);
  for (const load of recipe.loads) await addLoad(page, load);
  for (const tie of recipe.ties ?? []) await addTie(page, tie);
  for (const contact of recipe.contacts ?? []) await addContact(page, contact);
  for (const coupling of recipe.couplings ?? [])
    await addCoupling(page, coupling);
  if (recipe.temperature) await addTemperature(page, recipe.temperature);
  lap("boundary");
  if (recipe.optimize === undefined) {
    await solve(page, recipe.largeDeformation);
    lap("solve");
  } else {
    await optimize(page, recipe.optimize);
    lap("optimize");
  }
  return { counts, seconds };
}

// Mesh the built model again with other mesher settings (a different element
// order, say) and run the static solve. The re-mesh keeps every support and
// load on its CAD faces and clears the previous result.
export async function remeshAndSolve(
  page: Page,
  mesh: MeshStep,
): Promise<void> {
  await meshIt(page, "mesh", mesh);
  await expect
    .poll(async () => (await snapshot(page)).elementOrder)
    .toBe(mesh.order);
  await solve(page);
}

// ── What the build made ───────────────────────────────────────────────────────

export interface FaceCheck {
  cadFaceId: number | null;
  // The entry's nodes are exactly the current mesh's nodes of its CAD face —
  // what a fresh pick of that face gives (an Edge entry: the face's rim on
  // the shell).
  onMesh: boolean;
}

// The node a pick on a Beam body's free end face gives: the beam's end node,
// at the face's centroid (lib/beamBodies freeBeamEndFaceNodes). Null for a
// face that is no beam's end, or one a solid's mesh covers (the joint).
function beamEndNode(snap: Snapshot, cadFaceId: number): number | null {
  if (snap.surfaceFaceIds.includes(cadFaceId)) return null;
  for (const { beamBody: beam } of snap.properties) {
    if (beam === undefined) continue;
    const at =
      beam.startFace === cadFaceId
        ? beam.start
        : beam.endFace === cadFaceId
          ? beam.end
          : null;
    if (at === null) continue;
    const node = snap.nodes.find(
      (n) =>
        Math.hypot(n.x - at[0], n.y - at[1], n.z - at[2]) <= 1e-6 * beam.length,
    );
    if (node === undefined)
      throw new Error(`no beam node at the centroid of CAD face ${cadFaceId}`);
    return node.id;
  }
  return null;
}

export function groupFaces(snap: Snapshot, faces: StoreFace[]): FaceCheck[] {
  const rim = faces.some((f) => f.geometry === "edge")
    ? snapshotRim(snap)
    : null;
  return faces.map((f) => {
    if (f.cadFaceId === undefined) return { cadFaceId: null, onMesh: false };
    const beamEnd = beamEndNode(snap, f.cadFaceId);
    const expected = (
      rim && f.geometry === "edge"
        ? (rim.nodesByFace.get(f.cadFaceId) ?? [])
        : beamEnd !== null
          ? [beamEnd]
          : nodesOfFaces(snap, [f.cadFaceId]).map((i) => snap.nodes[i].id)
    ).join(",");
    return {
      cadFaceId: f.cadFaceId,
      onMesh: [...f.nodeIds].sort((a, b) => a - b).join(",") === expected,
    };
  });
}

// The CAD faces a recipe's face list names, in the solved model's numbering.
export function recipeFaceIds(snap: Snapshot, faces: FaceRef[]): number[] {
  return faces.map((f) => resolveFace(snap, f.at).cadFaceId);
}

// ── The read-out, exactly as the contract defines the probe ──────────────────

export function probeValue(snap: Snapshot, probe: Probe): number {
  const disp = snap.displacements;
  if (!disp) throw new Error("the model is not solved");
  if (disp.length !== 3 * snap.nodes.length)
    throw new Error(
      `${disp.length / 3} displacements for ${snap.nodes.length} nodes`,
    );
  const faceNodes = (faces: FaceRef[]) =>
    nodesOfFaces(snap, recipeFaceIds(snap, faces));
  let value: number;
  if (probe.kind === "contactForce") {
    const index = snap.contactGroups.findIndex((g) => g.name === probe.contact);
    if (index < 0)
      throw new Error(`the model has no contact "${probe.contact}"`);
    if (snap.contactForces === null)
      throw new Error("the result carries no contact forces");
    value = snap.contactForces[index];
  } else if (probe.kind === "displacement") {
    if (probe.faces) {
      const nodes = faceNodes(probe.faces);
      value =
        nodes.reduce((s, i) => s + disp[3 * i + probe.component], 0) /
        nodes.length;
    } else {
      if (!probe.at) throw new Error("displacement probe needs faces or at");
      const at = probe.at;
      let best = -1;
      let bestDist = Infinity;
      snap.nodes.forEach((n, i) => {
        const dist = norm(sub([n.x, n.y, n.z], at));
        if (dist < bestDist) [best, bestDist] = [i, dist];
      });
      value = disp[3 * best + probe.component];
    }
  } else if (probe.kind === "twist") {
    const nodes = faceNodes(probe.faces);
    const centroid = scale(
      nodes.reduce<Point>(
        (s, i) => add(s, [snap.nodes[i].x, snap.nodes[i].y, snap.nodes[i].z]),
        [0, 0, 0],
      ),
      1 / nodes.length,
    );
    const axis: Point = [0, 0, 0];
    axis[probe.axis] = 1;
    const size = modelSize(snap.tess.points);
    let sum = 0;
    let count = 0;
    for (const i of nodes) {
      const n = snap.nodes[i];
      const rel = sub([n.x, n.y, n.z], centroid);
      const perp = sub(rel, scale(axis, dot(rel, axis)));
      const r2 = dot(perp, perp);
      if (r2 <= 1e-18 * size * size) continue; // on the axis
      const displacement: Point = [
        disp[3 * i],
        disp[3 * i + 1],
        disp[3 * i + 2],
      ];
      sum += cross(perp, displacement)[probe.axis] / r2;
      count++;
    }
    if (count === 0) throw new Error("twist probe: every node is on the axis");
    value = sum / count;
  } else if (isPointStressProbe(probe)) {
    throw new Error(
      "a stress field at a point is read in the Results panel (readStressAtPoint), not from a snapshot",
    );
  } else {
    const vm = snap.nodalVonMises;
    if (!vm) throw new Error("the result carries no von Mises field");
    // A node no element uses has no stress (NaN), so it is never the max.
    const nodes = probe.faces
      ? faceNodes(probe.faces)
      : snap.nodes.flatMap((_, i) => (Number.isNaN(vm[i]) ? [] : [i]));
    value = Math.max(...nodes.map((i) => vm[i]));
  }
  return probe.divideBy === undefined ? value : value / probe.divideBy;
}

// The Results panel's reading of a stress field at a point, as a user takes
// it: pick the field, the shell surface where the model has shells, type the
// point into the probe's coordinates, and read the probe's row.
export async function readStressAtPoint(
  page: Page,
  probe: Extract<Probe, { at: Point; kind: "stress" }>,
): Promise<number> {
  await page.getByTestId("plot-field").selectOption(probe.field);
  if (probe.surface !== undefined)
    await page.getByTestId("shell-surface").selectOption(probe.surface);
  const before = await page.locator('[data-testid^="probe-row-"]').count();
  // A 2D model asks only for the coordinates in its plane (KOF-631).
  const plane = await page.evaluate(
    () =>
      (
        window as unknown as {
          __kofemStore: {
            getState(): {
              planeMesh: { frame: { normal: [number, number, number] } } | null;
            };
          };
        }
      ).__kofemStore.getState().planeMesh?.frame ?? null,
  );
  for (const axis of probePointAxes(plane))
    await page
      .getByTestId(`probe-at-${axis}`)
      .fill(String(probe.at[["x", "y", "z"].indexOf(axis)]));
  await page.getByTestId("probe-at-add").click();
  await expect(page.locator('[data-testid^="probe-row-"]')).toHaveCount(
    before + 1,
  );
  const ids = await page
    .locator('[data-testid^="probe-value-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
  const last = ids.filter((id) => id && /probe-value-\d+$/.test(id)).at(-1);
  if (!last) throw new Error("the probe placed at the point shows no value");
  const value = Number(await page.getByTestId(last).getAttribute("data-value"));
  if (!Number.isFinite(value))
    throw new Error(`the probe at the point reads ${value}`);
  return probe.divideBy === undefined ? value : value / probe.divideBy;
}

// ── Is the hand-built mesh the node-side one? ─────────────────────────────────

export interface MeshComparison {
  identical: boolean;
  gui: { nodes: number; tets: number };
  node: { nodes: number; tets: number };
  maxCoordDiff: number | null;
}

interface EngineMesh {
  vertices: Float64Array;
  tetrahedra: Int32Array;
}
interface Engine {
  tessellate_step(bytes: Uint8Array, opts: string): unknown;
  generate_fem_mesh(opts: string): EngineMesh | { overlaps: unknown[] };
}

// Mesh the geometry the app holds now (after its splits) in Node with a fresh
// engine and the worker's exact options, at the sizes the app's mesh request
// used (the store's meshSizes: global, region and face sizes), and compare with
// the app's mesh.
export async function compareWithNodeMesh(page: Page): Promise<MeshComparison> {
  const app = await page.evaluate(() => {
    const st = (
      window as unknown as {
        __kofemStore: {
          getState(): {
            stepBytes: Uint8Array | null;
            nodes: StoreNode[];
            elements: { type: string; nodeIds: number[] }[];
            properties: { id: number; sourceBodyId?: number }[];
            meshSizes: {
              max: number;
              min: number;
              regions: Record<number, number>;
              faces: Record<number, number>;
            } | null;
          };
        };
      }
    ).__kofemStore.getState();
    if (!st.stepBytes) throw new Error("the app holds no STEP bytes");
    if (!st.meshSizes)
      throw new Error("the app's mesh records no sizes it was made with");
    return {
      sizes: st.meshSizes,
      // The CAD solids (isCadBody): a shell section a mesh derived names its
      // source body.
      solidIds: st.properties
        .filter((p) => p.sourceBodyId === undefined)
        .map((p) => p.id),
      bytes: Array.from(st.stepBytes),
      coords: st.nodes.flatMap((n) => [n.x, n.y, n.z]),
      tets: st.elements
        .filter((e) => e.type === "CTETRA")
        .flatMap((e) => e.nodeIds),
    };
  });
  const engine = (await loadEngine()) as Engine;
  engine.tessellate_step(
    Uint8Array.from(app.bytes),
    JSON.stringify({ ...TESSELLATION_OPTIONS, format: "step" }),
  );
  const solidSizes = solidMaxSizes(
    app.solidIds,
    app.sizes.regions,
    app.sizes.max,
  );
  const faceSizes = Object.entries(app.sizes.faces).map(([face, size]) => ({
    face: Number(face),
    max_size: size,
  }));
  const dto = engine.generate_fem_mesh(
    JSON.stringify({
      max_element_size: app.sizes.max,
      min_element_size: app.sizes.min,
      ...(solidSizes ? { solid_max_sizes: solidSizes } : {}),
      ...(faceSizes.length > 0 ? { face_max_sizes: faceSizes } : {}),
      ...NETGEN_OPTIONS,
    }),
  );
  if ("overlaps" in dto)
    throw new Error("node-side mesh: the surface mesh overlaps itself");
  const vertices = Array.from(dto.vertices);
  const tets = Array.from(dto.tetrahedra);
  const sameShape =
    vertices.length === app.coords.length && tets.length === app.tets.length;
  let maxCoordDiff: number | null = null;
  if (sameShape) {
    maxCoordDiff = 0;
    for (let i = 0; i < vertices.length; i++)
      maxCoordDiff = Math.max(
        maxCoordDiff,
        Math.abs(vertices[i] - app.coords[i]),
      );
  }
  return {
    identical:
      sameShape &&
      maxCoordDiff === 0 &&
      tets.every((v, i) => v === app.tets[i]),
    gui: { nodes: app.coords.length / 3, tets: app.tets.length / 4 },
    node: { nodes: vertices.length / 3, tets: tets.length / 4 },
    maxCoordDiff,
  };
}
