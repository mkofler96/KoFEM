// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Linear tetrahedra lock in bending: with too few through a thin wall the
// solve returns a result that is too stiff, and refining the linear mesh a
// little barely moves it (KOF-274). This finds the thinnest wall of each solid
// body (planar or curved) and estimates how many elements span it, so the
// pre-flight can warn.

import {
  detectCurvedWalls,
  detectPlanarWalls,
  shellThinWallRule,
} from "../shellize.js";
import { buildVertexIndexer } from "../solveMeshPacking.js";
import { buildShellizeMesh } from "./autoShell.js";
import type {
  Constraint,
  Element,
  Node,
  Property,
  VolumeSolveModel,
} from "../../workers/solverTypes.js";
import { routeSolve } from "./route.js";
import { ModelRefusal, type RefusalKind } from "./refusals.js";
import { intlTag, tr } from "../../i18n/useLocale.js";
import { formatFixed, formatList } from "../../i18n/numbers.js";
import { refusalMessages } from "../../i18n/messages/refusals.js";

// Below this many linear elements through a wall the bending stiffness is
// more than ~12 % too high (100×20×3 mm cantilever: 3 elements → 72 % of the
// converged deflection, 4 → 88 %).
export const MIN_LINEAR_ELEMENTS_THROUGH_WALL = 4;

export interface ThinWallFinding {
  bodyId: number;
  thickness: number; // mm
  elementsThrough: number; // estimated linear elements across the wall
  // A tube or bend rather than a flat wall.
  curved: boolean;
}

// KOF-567; "pending" while the check waits for the solver worker (KOF-630).
export type ThinWallCheck =
  | { status: "done"; findings: ThinWallFinding[] }
  | { status: "failed" }
  | { status: "pending" };

export interface ThinWallCheckInput {
  nodes: Node[];
  elements: Element[];
  properties: Property[];
  surfaceTriangles?: [number, number, number][];
  surfaceFaceIds?: number[];
  elementOrder: number;
  // The supports' held DOFs; absent or empty for none.
  constraints?: Constraint[];
}

// A normal this close to an axis is along it: Uz holds a face whose normal is z.
const ALONG_AXIS = 1 - 1e-6;

// Whether every node of CAD face `face` is held along `normal` (unit), or in
// all three directions. A wall held so on a whole face cannot bend through its
// thickness, which is what linear elements get too stiff in: the tied
// thick-walled cylinder, a plane-strain slice held in z on its end faces, is
// within 1 % of Lamé with 2.5 elements through those faces (KOF-630).
function heldAcross(
  face: number,
  normal: readonly [number, number, number] | null,
  triangles: [number, number, number][],
  faceIds: number[],
  held: Map<number, Set<number>>,
): boolean {
  const axis =
    normal === null
      ? -1
      : normal.findIndex((component) => Math.abs(component) >= ALONG_AXIS);
  let any = false;
  for (let t = 0; t < triangles.length; t++) {
    if (faceIds[t] !== face) continue;
    for (const nodeId of triangles[t]) {
      const dofs = held.get(nodeId);
      if (dofs === undefined) return false;
      const fixed =
        (axis >= 0 && dofs.has(axis)) ||
        [0, 1, 2].every((dof) => dofs.has(dof));
      if (!fixed) return false;
      any = true;
    }
  }
  return any;
}

// Mean edge length of the surface triangles on one CAD face.
function meanFaceEdge(
  nodes: Node[],
  triangles: [number, number, number][],
  faceIds: number[],
  face: number,
): number {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const at = (id: number): Node => {
    const node = byId.get(id);
    if (!node)
      throw new Error(`surface triangle references unknown node ${id}`);
    return node;
  };
  let sum = 0;
  let count = 0;
  triangles.forEach((tri, t) => {
    if (faceIds[t] !== face) return;
    for (let k = 0; k < 3; k++) {
      const from = at(tri[k]);
      const to = at(tri[(k + 1) % 3]);
      sum += Math.hypot(from.x - to.x, from.y - to.y, from.z - to.z);
      count++;
    }
  });
  if (count === 0)
    throw new Error(`wall face ${face} has no surface triangles in the mesh`);
  return sum / count;
}

// The solid bodies whose thinnest wall holds fewer than
// MIN_LINEAR_ELEMENTS_THROUGH_WALL linear elements. Empty for a quadratic
// mesh, a mixed shell/solid mesh, or a mesh without surface data. Needs the
// Rust module loaded (it runs the wall detector). Throws on surface data whose
// triangles and face ids do not pair up.
export function thinWallFindings(input: ThinWallCheckInput): ThinWallFinding[] {
  const { nodes, elements, properties, surfaceTriangles, surfaceFaceIds } =
    input;
  if (input.elementOrder !== 1) return [];
  if (!surfaceTriangles || !surfaceFaceIds || surfaceTriangles.length === 0)
    return [];
  if (surfaceFaceIds.length !== surfaceTriangles.length)
    throw new Error(
      `the mesh has ${surfaceTriangles.length} surface triangles but ${surfaceFaceIds.length} CAD face ids`,
    );
  if (elements.some((e) => e.type !== "CTETRA")) return [];

  const vid = buildVertexIndexer(nodes);
  const held = new Map<number, Set<number>>();
  for (const { nodeId, dof } of input.constraints ?? []) {
    const dofs = held.get(nodeId) ?? new Set<number>();
    dofs.add(dof);
    held.set(nodeId, dofs);
  }
  const findings: ThinWallFinding[] = [];
  const maxWall = shellThinWallRule().max_wall;
  for (const property of properties) {
    if (property.suppressed || property.discretization === "shell") continue;
    const bodyTets = elements.filter((e) => e.propertyId === property.id);
    if (bodyTets.length === 0) continue;
    // Only this body goes to the detector: it drops faces under 1 % of the
    // largest face it sees, so a big neighbour would hide a small body's walls.
    const bodyNodes = new Set(bodyTets.flatMap((e) => e.nodeIds));
    const bodyTris: [number, number, number][] = [];
    const bodyFaces: number[] = [];
    surfaceTriangles.forEach((tri, t) => {
      if (!tri.every((id) => bodyNodes.has(id))) return;
      bodyTris.push(tri);
      bodyFaces.push(surfaceFaceIds[t]);
    });
    const mesh = buildShellizeMesh(nodes, bodyTets, bodyTris, bodyFaces, vid);
    // Planar walls from the planar pass; tubes and bends from the curved-wall
    // pass (KOF-312).
    const measured = [
      ...detectPlanarWalls(mesh, { maxWall }).map((wall) => ({
        body: wall.body,
        face: wall.keep,
        partner: wall.partner,
        normal: wall.normal,
        thk: wall.thk,
        curved: false,
      })),
      ...detectCurvedWalls(mesh, { maxWall }).map((wall) => ({
        ...wall,
        normal: null,
        curved: true,
      })),
    ];
    let worst: ThinWallFinding | null = null;
    for (const wall of measured) {
      if (wall.body !== property.id) continue;
      if (
        [wall.face, wall.partner].some((face) =>
          heldAcross(face, wall.normal, bodyTris, bodyFaces, held),
        )
      )
        continue;
      const edge = meanFaceEdge(nodes, bodyTris, bodyFaces, wall.face);
      const elementsThrough = wall.thk / edge;
      if (worst === null || elementsThrough < worst.elementsThrough)
        worst = {
          bodyId: property.id,
          thickness: wall.thk,
          elementsThrough,
          curved: wall.curved,
        };
    }
    if (worst && worst.elementsThrough < MIN_LINEAR_ELEMENTS_THROUGH_WALL)
      findings.push(worst);
  }
  return findings;
}

// The remedies for a thin wall that the model's routing takes: quadratic
// elements for the whole model, a shell per body. A remedy is refused when
// routing the model with it brings a refusal of another kind than the model
// already has; one the model already has is no reason against the remedy.
export interface ThinWallRemedies {
  quadratic: boolean;
  shellBodies: ReadonlySet<number>;
}

function refusalKind(model: VolumeSolveModel): RefusalKind | null {
  try {
    routeSolve(model);
    return null;
  } catch (err) {
    if (!(err instanceof ModelRefusal)) throw err;
    return err.kind;
  }
}

export function thinWallRemedies(
  model: VolumeSolveModel,
  bodyIds: readonly number[],
): ThinWallRemedies {
  const current = refusalKind(model);
  const takes = (changed: VolumeSolveModel) => {
    const kind = refusalKind(changed);
    return kind === null || kind === current;
  };
  const shellBodies = new Set(
    bodyIds.filter((bodyId) =>
      takes({
        ...model,
        properties: model.properties.map((property) =>
          property.id === bodyId
            ? { ...property, discretization: "shell" as const }
            : property,
        ),
      }),
    ),
  );
  return { quadratic: takes({ ...model, elementOrder: 2 }), shellBodies };
}

// One pre-flight warning: what the user must do, in the row, how thin each
// wall is, on hover, and whether quadratic elements are a remedy the row can
// apply (KOF-633).
export interface ThinWallWarning {
  message: string;
  detail?: string;
  quadratic: boolean;
}

type Remedy =
  "thinWall" | "thinWallQuadratic" | "thinWallShell" | "thinWallRefine";

function remedyOf(bodyId: number, remedies: ThinWallRemedies): Remedy {
  const shell = remedies.shellBodies.has(bodyId);
  return remedies.quadratic
    ? shell
      ? "thinWall"
      : "thinWallQuadratic"
    : shell
      ? "thinWallShell"
      : "thinWallRefine";
}

// The pre-flight warnings of a thin-wall check: one for all the bodies that
// take the same remedies, or one that says the walls went unchecked and how
// to stay safe without the check.
export function thinWallWarnings(
  check: ThinWallCheck,
  remedies: ThinWallRemedies,
): ThinWallWarning[] {
  if (check.status === "pending") return [];
  const text = tr(refusalMessages);
  if (check.status === "failed")
    return [
      {
        message: remedies.quadratic
          ? text.thinWallCheckFailed
          : text.thinWallCheckFailedRefine,
        quadratic: remedies.quadratic,
      },
    ];
  const groups = new Map<Remedy, ThinWallFinding[]>();
  for (const finding of check.findings) {
    const remedy = remedyOf(finding.bodyId, remedies);
    const group = groups.get(remedy);
    if (group) group.push(finding);
    else groups.set(remedy, [finding]);
  }
  const intl = intlTag();
  return [...groups].map(([remedy, findings]) => ({
    message: text[remedy](
      formatList(
        findings.map((finding) => String(finding.bodyId)),
        intl,
      ),
      findings.length,
    ),
    detail: findings
      .map((finding) =>
        text.thinWallDetail(
          finding.bodyId,
          formatFixed(finding.elementsThrough, 1, intl),
          formatFixed(finding.thickness, 1, intl),
        ),
      )
      .join(" "),
    quadratic: remedies.quadratic,
  }));
}
