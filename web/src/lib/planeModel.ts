// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The 2D model (KOF-522): a body is 2D when its element type is plane strain
// or plane stress, and then carries its basis (lib/planeBasis) and a
// thickness, or a depth under plane strain. A model is all 2D or all 3D, of
// one 2D type, in one plane; the Mesh step refuses anything else here, naming
// the bodies, before meshing.

import type {
  Element,
  Node,
  PlaneEdgeMidpoint,
  PlaneMesh,
  Property,
} from "../store/geometrySlice";
import type { PlaneBasis, PlaneBasisMesh, PlaneFrame } from "./planeBasis";
import type { PlaneEdge } from "./planeLoads";
import type { PlaneIdealisation } from "./solve/planeRust";
import { solidName } from "./regions";
import { intlTag, tr } from "../i18n/useLocale";
import { formatList, formatSignificant, parseStored } from "../i18n/numbers";
import { planeMessages } from "../i18n/messages/plane";

export type PlaneDiscretization = "planeStrain" | "planeStress";

/** A body's 2D basis as the engine measured it when it was set: the basis,
 *  the plane's frame, and the body's depth along the normal (null when the
 *  body is no prism along it). */
export interface BodyPlaneBasis {
  basis: PlaneBasis;
  frame: PlaneFrame;
  depth: number | null;
}

export function isPlaneDiscretization(
  discretization: string | undefined,
): discretization is PlaneDiscretization {
  return discretization === "planeStrain" || discretization === "planeStress";
}

export function planeIdealisation(
  discretization: PlaneDiscretization,
): PlaneIdealisation {
  return discretization === "planeStrain" ? "plane_strain" : "plane_stress";
}

// The CAD bodies the model analyses: not suppressed, not a mesh's section.
function activeBodies(properties: Property[]): Property[] {
  return properties.filter(
    (p) => p.sourceBodyId === undefined && p.suppressed !== true,
  );
}

/** The 2D bodies the model analyses, in id order. */
export function planeBodies(properties: Property[]): Property[] {
  return activeBodies(properties).filter((p) =>
    isPlaneDiscretization(p.discretization),
  );
}

const names = (properties: Property[], bodies: Property[]): string =>
  bodies.map((p) => solidName(properties, p.id)).join(", ");

const dot = (a: readonly number[], b: readonly number[]) =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Relative to the planes' distance from the origin, at least 1 mm.
const SAME_PLANE_TOLERANCE = 1e-6;

/** Whether two frames lie in one plane, whichever way their normals face. */
export function samePlane(a: PlaneFrame, b: PlaneFrame): boolean {
  if (Math.abs(Math.abs(dot(a.normal, b.normal)) - 1) > SAME_PLANE_TOLERANCE)
    return false;
  const scale = Math.max(1, Math.hypot(...a.origin), Math.hypot(...b.origin));
  const apart = [0, 1, 2].map((k) => b.origin[k] - a.origin[k]);
  return Math.abs(dot(apart, a.normal)) <= SAME_PLANE_TOLERANCE * scale;
}

/** Why the bodies' element types make no model, or null: 2D mixed with Solid
 *  or Shell, plane strain with plane stress, or 2D bases in two planes. */
export function planeModelRefusal(properties: Property[]): string | null {
  const text = tr(planeMessages);
  const bodies = activeBodies(properties);
  const planar = bodies.filter((p) => isPlaneDiscretization(p.discretization));
  if (planar.length === 0) return null;
  const others = bodies.filter((p) => !isPlaneDiscretization(p.discretization));
  if (others.length > 0)
    return text.mixedTypes(
      names(properties, planar),
      planar.length,
      names(properties, others),
      others.length,
    );
  const strain = planar.filter((p) => p.discretization === "planeStrain");
  const stress = planar.filter((p) => p.discretization === "planeStress");
  if (strain.length > 0 && stress.length > 0)
    return text.mixedIdealisations(
      names(properties, strain),
      names(properties, stress),
    );
  const based = planar.filter((p) => p.planeBasis !== undefined);
  for (const body of based.slice(1)) {
    const first = based[0];
    if (
      first.planeBasis &&
      body.planeBasis &&
      !samePlane(first.planeBasis.frame, body.planeBasis.frame)
    )
      return text.twoPlanes(
        solidName(properties, first.id),
        solidName(properties, body.id),
      );
  }
  return null;
}

/** The thickness (plane stress) or depth (plane strain) of a 2D body in mm,
 *  or the message naming the body and what is wrong with it. */
export function planeThicknessOf(
  properties: Property[],
  body: Property,
): { thickness: number } | { problem: string } {
  const text = tr(planeMessages);
  const name = solidName(properties, body.id);
  const typed = body.planeThickness?.trim();
  if (typed === undefined || typed === "")
    return {
      problem:
        body.discretization === "planeStrain"
          ? text.missingDepth(name)
          : text.missingThickness(name),
    };
  const thickness = storedThickness(typed);
  if (thickness === undefined)
    return { problem: text.thicknessInvalid(name, typed) };
  return { thickness };
}

/** What keeps a 2D body from being meshed — no basis, or no valid thickness
 *  — for the first such body, naming it; null when every 2D body is ready. */
export function planeBodyMissing(properties: Property[]): string | null {
  for (const body of planeBodies(properties)) {
    if (body.planeBasis === undefined)
      return tr(planeMessages).missingBasis(solidName(properties, body.id));
    const thickness = planeThicknessOf(properties, body);
    if ("problem" in thickness) return thickness.problem;
  }
  return null;
}

const AXES = ["x", "y", "z"] as const;
// Three significant digits, without trailing zeros: 0.707, 2.5, 0.
const short = (value: number) => formatSignificant(value, 3, intlTag());

/** What the user calls a basis: "Face 7", "Plane z = 2.5 mm", or a plane by
 *  a point and its normal. */
export function planeBasisLabel(basis: PlaneBasis): string {
  const text = tr(planeMessages);
  if (basis.kind === "face") return text.faceName(basis.face);
  const length = Math.hypot(...basis.normal);
  const unit = basis.normal.map((c) => c / length);
  const axis = unit.findIndex((c) => Math.abs(Math.abs(c) - 1) < 1e-12);
  if (axis >= 0) return text.axisPlane(AXES[axis], short(basis.origin[axis]));
  const intl = intlTag();
  return text.skewPlane(
    formatList(basis.origin.map(short), intl),
    formatList(unit.map(short), intl),
  );
}

/** What the Mesh step meshes: the volume mesh of a 3D model, or the 2D
 *  bodies with their one thickness, meshed as one domain (lib/planeBasis); or
 *  the refusal naming the bodies — a model rule first, then what a body is
 *  missing. The bodies share one thickness, the plane solve's, and one kind
 *  of basis: faces meshed with their shared edges, or one cut plane through
 *  them all. */
export function planeMeshTarget(
  properties: Property[],
):
  | { kind: "volume" }
  | { kind: "plane"; bodies: Property[]; thickness: number }
  | { kind: "refused"; message: string } {
  const bodies = planeBodies(properties);
  if (bodies.length === 0) return { kind: "volume" };
  const rule = planeModelRefusal(properties) ?? planeBodyMissing(properties);
  if (rule !== null) return { kind: "refused", message: rule };
  const text = tr(planeMessages);
  const faced = bodies.find((p) => p.planeBasis?.basis.kind === "face");
  const cut = bodies.find((p) => p.planeBasis?.basis.kind === "plane");
  if (faced && cut)
    return {
      kind: "refused",
      message: text.mixedBasisKinds(
        solidName(properties, faced.id),
        solidName(properties, cut.id),
      ),
    };
  const thicknesses = bodies.map((body) => planeThicknessOf(properties, body));
  const values: number[] = [];
  for (const measured of thicknesses) {
    if ("problem" in measured)
      return { kind: "refused", message: measured.problem };
    values.push(measured.thickness);
  }
  const other = values.findIndex((t) => t !== values[0]);
  if (other > 0)
    return {
      kind: "refused",
      message: text.twoThicknesses(
        solidName(properties, bodies[0].id),
        String(values[0]),
        solidName(properties, bodies[other].id),
        String(values[other]),
      ),
    };
  return { kind: "plane", bodies, thickness: values[0] };
}

/** The thickness (mm) a surface element stands for: a shell facet's section
 *  thickness, or a 2D triangle's thickness or depth as typed on its body;
 *  undefined when there is none (blank or not a positive number). */
export function triangleThickness(
  type: "CTRIA3" | "CPLANE3",
  property: Pick<Property, "thickness" | "planeThickness"> | undefined,
): number | undefined {
  if (type === "CTRIA3") return property?.thickness;
  return property?.planeThickness === undefined
    ? undefined
    : storedThickness(property.planeThickness);
}

// A 2D body's thickness or depth as its field stored it (storedText), for the
// solve and the statistics alike; undefined unless a positive number.
function storedThickness(text: string): number | undefined {
  const thickness = parseStored(text);
  return Number.isFinite(thickness) && thickness > 0 ? thickness : undefined;
}

/** Why a 3D mesh cannot be solved now that bodies are 2D, naming them; null
 *  when no body is 2D. A 2D body is solved only on its own 2D mesh. */
export function volumeMeshOf2DRefusal(properties: Property[]): string | null {
  const bodies = planeBodies(properties);
  if (bodies.length === 0) return null;
  return tr(planeMessages).volumeMeshOf2D(
    names(properties, bodies),
    bodies.length,
  );
}

/** Whether two bases are the same: the same face, or the same plane given
 *  the same way. */
export function sameBasis(a: PlaneBasis, b: PlaneBasis): boolean {
  if (a.kind === "face") return b.kind === "face" && a.face === b.face;
  if (b.kind === "face") return false;
  return (
    a.origin.every((c, k) => c === b.origin[k]) &&
    a.normal.every((c, k) => c === b.normal[k])
  );
}

/** The model a 2D mesh (lib/planeBasis) makes, as the store holds it: the
 *  nodes and CPLANE3 triangles numbered from 0, the triangles as the surface
 *  — on their body's basis face, so a pick on the domain names it; a cut
 *  plane's lie on no CAD face — and what the mesh is a section of. Throws
 *  for a meshed body without a 2D basis. */
export function planeMeshModel(
  mesh: PlaneBasisMesh,
  properties: readonly Property[],
): {
  nodes: Node[];
  elements: Element[];
  surfaceTriangles: [number, number, number][];
  surfaceFaceIds: number[] | null;
  planeMesh: PlaneMesh;
} {
  const bodyIds = [...new Set(mesh.triangleBodies)].sort((a, b) => a - b);
  const bases: PlaneBasis[] = [];
  const basisFace = new Map<number, number>();
  for (const id of bodyIds) {
    const body = properties.find((p) => p.id === id);
    if (!body?.planeBasis)
      throw new Error(`Cannot apply a 2D mesh: body ${id} has no 2D basis`);
    bases.push(body.planeBasis.basis);
    if (body.planeBasis.basis.kind === "face")
      basisFace.set(id, body.planeBasis.basis.face);
  }
  const nodes: Node[] = [];
  for (let i = 0; i < mesh.vertices.length / 3; i++)
    nodes.push({
      id: i,
      x: mesh.vertices[3 * i],
      y: mesh.vertices[3 * i + 1],
      z: mesh.vertices[3 * i + 2],
    });
  const triangles: [number, number, number][] = [];
  for (let t = 0; t < mesh.triangles.length / 3; t++)
    triangles.push([
      mesh.triangles[3 * t],
      mesh.triangles[3 * t + 1],
      mesh.triangles[3 * t + 2],
    ]);
  const edges: PlaneEdge[] = [];
  for (let e = 0; e < mesh.boundaryEdges.length / 3; e++)
    edges.push({
      a: mesh.boundaryEdges[3 * e],
      b: mesh.boundaryEdges[3 * e + 1],
      face: mesh.boundaryEdges[3 * e + 2],
    });
  const edgeMidpoints: PlaneEdgeMidpoint[] = [];
  for (let e = 0; e < mesh.edgeSegments.length / 2; e++)
    edgeMidpoints.push({
      a: mesh.edgeSegments[2 * e],
      b: mesh.edgeSegments[2 * e + 1],
      point: [
        mesh.edgeMidpoints[3 * e],
        mesh.edgeMidpoints[3 * e + 1],
        mesh.edgeMidpoints[3 * e + 2],
      ],
    });
  return {
    nodes,
    elements: triangles.map((nodeIds, id) => ({
      id,
      type: "CPLANE3",
      nodeIds,
      propertyId: mesh.triangleBodies[id],
    })),
    surfaceTriangles: triangles,
    surfaceFaceIds:
      basisFace.size > 0
        ? triangles.map((_, t) => {
            const face = basisFace.get(mesh.triangleBodies[t]);
            if (face === undefined)
              throw new Error(
                `Cannot apply a 2D mesh: body ${mesh.triangleBodies[t]} has no basis face`,
              );
            return face;
          })
        : null,
    planeMesh: { bodyIds, bases, frame: mesh.frame, edges, edgeMidpoints },
  };
}
