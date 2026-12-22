// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Linear tetrahedra lock in bending: with too few through a thin wall that
// bends, the solve returns a result that is too stiff, and refining the linear
// mesh a little barely moves it (KOF-274). A wall that only stretches or
// shears they carry exactly, so the check reads the solved result: it finds
// each solid body's walls (planar or curved), measures how much each bends,
// and estimates how much compliance the linear elements lack there
// (crates/kofem-fem/src/wall_bending.rs, KOF-665).

import {
  detectCurvedWalls,
  detectPlanarWalls,
  shellThinWallRule,
} from "../shellize.js";
import { buildVertexIndexer } from "../solveMeshPacking.js";
import { buildShellizeMesh } from "./autoShell.js";
import type {
  Element,
  Material,
  Node,
  Property,
  VolumeSolveModel,
} from "../../workers/solverTypes.js";
import { routeSolve } from "./route.js";
import { ModelRefusal, type RefusalKind } from "./refusals.js";
import { intlTag, tr } from "../../i18n/useLocale.js";
import { formatFixed, formatList } from "../../i18n/numbers.js";
import { refusalMessages } from "../../i18n/messages/refusals.js";
import { solidStrainEnergy, wallBending } from "../../wasm/fem/kofem_wasm.js";
import { release } from "./rustFailure.js";

// A body is flagged when its walls' bending, by the estimate, leaves the
// solve this much of its compliance short: what four linear elements through
// a wall in pure bending lack (r(4) = 16/20.1 of the converged deflection),
// the bar the check held before it read the result.
export const THIN_WALL_SHORTFALL = 0.2;

export interface ThinWallFinding {
  bodyId: number;
  // The wall of the body whose bending lacks the most energy.
  thickness: number; // mm
  elementsThrough: number; // estimated linear elements across the wall
  // A tube or bend rather than a flat wall.
  curved: boolean;
  // The share of the solve's compliance the body's walls lack, by the
  // estimate.
  shortfall: number;
}

// KOF-567; "pending" while the check waits for the solver worker (KOF-630).
// It reads a solved result, so a model has none before its first solve.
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
  materials: Material[];
  // The solved displacements, three per node in `nodes` order.
  displacements: Float64Array;
}

function materialOf(
  property: Property,
  materials: readonly Material[],
): Material {
  const material = materials.find((m) => m.id === property.materialId);
  if (!material)
    throw new Error(
      `body ${property.id} uses material ${property.materialId}, which the model does not have`,
    );
  return material;
}

// The solid bodies whose walls' bending leaves the solve at least
// THIN_WALL_SHORTFALL of its compliance short. A wall that only stretches,
// or one held across its thickness so that it cannot bend (KOF-630), lacks
// nothing. Empty for a quadratic mesh, a
// mixed shell/solid mesh, or a mesh without surface data. Needs the Rust
// module loaded. Throws on surface data whose triangles and face ids do not
// pair up, displacements that are not three per node, or a body whose
// material is missing.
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
  if (input.displacements.length !== 3 * nodes.length)
    throw new Error(
      `${input.displacements.length} displacement values for ${nodes.length} nodes`,
    );

  const vid = buildVertexIndexer(nodes);
  const points = new Float64Array(3 * nodes.length);
  nodes.forEach((node, i) => points.set([node.x, node.y, node.z], 3 * i));

  // The whole model's strain energy: the work the load did on it.
  const solids = elements.filter((e) => {
    const property = properties.find((p) => p.id === e.propertyId);
    return property !== undefined && !property.suppressed;
  });
  const materialOfElement = solids.map((e) => {
    const property = properties.find((p) => p.id === e.propertyId);
    if (!property)
      throw new Error(`element ${e.id} has no body ${e.propertyId}`);
    return materialOf(property, input.materials);
  });
  const energy = solidStrainEnergy(
    points,
    input.displacements,
    Uint32Array.from(
      solids.flatMap((e) => e.nodeIds.map((id) => vid(id, "element"))),
    ),
    Float64Array.from(materialOfElement, (m) => m.young),
    Float64Array.from(materialOfElement, (m) => m.poisson),
  );

  const findings: ThinWallFinding[] = [];
  const maxWall = shellThinWallRule().max_wall;
  for (const property of properties) {
    if (property.suppressed || property.discretization === "shell") continue;
    const bodyTets = elements.filter((e) => e.propertyId === property.id);
    if (bodyTets.length === 0) continue;
    const material = materialOf(property, input.materials);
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
        thk: wall.thk,
        curved: false,
      })),
      ...detectCurvedWalls(mesh, { maxWall }).map((wall) => ({
        ...wall,
        curved: true,
      })),
    ];
    const faceTriangles = (face: number) =>
      Uint32Array.from(
        bodyTris.flatMap((tri, t) =>
          bodyFaces[t] === face ? tri.map((id) => vid(id, "wall face")) : [],
        ),
      );
    let missing = 0;
    let worst: {
      missing: number;
      finding: Omit<ThinWallFinding, "shortfall">;
    } | null = null;
    for (const wall of measured) {
      if (wall.body !== property.id) continue;
      const estimate = wallBending(
        points,
        input.displacements,
        faceTriangles(wall.face),
        faceTriangles(wall.partner),
        wall.thk,
        material.young,
        material.poisson,
      );
      try {
        missing += estimate.missingEnergy;
        if (worst === null || estimate.missingEnergy > worst.missing)
          worst = {
            missing: estimate.missingEnergy,
            finding: {
              bodyId: property.id,
              thickness: wall.thk,
              elementsThrough: estimate.elementsThrough,
              curved: wall.curved,
            },
          };
      } finally {
        release(estimate);
      }
    }
    if (worst === null) continue;
    // An unloaded model stores no energy and lacks none.
    const shortfall = missing === 0 ? 0 : missing / (energy + missing);
    if (shortfall >= THIN_WALL_SHORTFALL)
      findings.push({ ...worst.finding, shortfall });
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
