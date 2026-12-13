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
  Element,
  Node,
  Property,
  VolumeSolveModel,
} from "../../workers/solverTypes.js";
import { routeSolve } from "./route.js";
import { ModelRefusal, type RefusalKind } from "./refusals.js";
import { tr } from "../../i18n/useLocale.js";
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

// KOF-567
// "pending" while the check waits for the solver worker (KOF-630).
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
        thk: wall.thk,
        curved: false,
      })),
      ...detectCurvedWalls(mesh, { maxWall }).map((wall) => ({
        ...wall,
        curved: true,
      })),
    ];
    let worst: ThinWallFinding | null = null;
    for (const wall of measured) {
      if (wall.body !== property.id) continue;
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

export function thinWallMessage(
  finding: ThinWallFinding,
  remedies: ThinWallRemedies,
): string {
  const text = tr(refusalMessages);
  const shell = remedies.shellBodies.has(finding.bodyId);
  const message = remedies.quadratic
    ? shell
      ? text.thinWall
      : text.thinWallQuadratic
    : shell
      ? text.thinWallShell
      : text.thinWallRefine;
  return message(
    finding.bodyId,
    finding.elementsThrough.toFixed(1),
    finding.thickness.toFixed(1),
  );
}

// The pre-flight warnings of a thin-wall check: one per finding, or one that
// says the walls went unchecked and how to stay safe without the check.
export function thinWallWarnings(
  check: ThinWallCheck,
  remedies: ThinWallRemedies,
): string[] {
  if (check.status === "pending") return [];
  if (check.status === "failed") {
    const text = tr(refusalMessages);
    return [
      remedies.quadratic
        ? text.thinWallCheckFailed
        : text.thinWallCheckFailedRefine,
    ];
  }
  return check.findings.map((finding) => thinWallMessage(finding, remedies));
}
