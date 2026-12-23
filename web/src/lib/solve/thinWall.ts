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
import { buildVertexIndexer, type VertexIndexer } from "../solveMeshPacking.js";
import { buildShellizeMesh } from "./autoShell.js";
import type {
  Element,
  Material,
  Node,
  Property,
  TemperatureLoad,
  VolumeSolveModel,
} from "../../workers/solverTypes.js";
import { routeSolve } from "./route.js";
import { ModelRefusal, type RefusalKind } from "./refusals.js";
import { intlTag, tr } from "../../i18n/useLocale.js";
import { formatFixed, formatList } from "../../i18n/numbers.js";
import { refusalMessages } from "../../i18n/messages/refusals.js";
import {
  evaluateFieldExpression,
  solidStrainEnergy,
  wallBending,
} from "../../wasm/fem/kofem_wasm.js";
import { release } from "./rustFailure.js";
import { thermalInputs } from "./thermal.js";

// Bodies are flagged when their walls' bending, by the estimate, leaves the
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
  // The share of the model's compliance the body's walls lack, by the
  // estimate.
  shortfall: number;
}

type WallFinding = Omit<ThinWallFinding, "shortfall">;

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
  // The temperature change the result was solved with; null: none.
  temperature: TemperatureLoad | null;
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

// The solid bodies whose walls' bending, together, leaves the solve at least
// THIN_WALL_SHORTFALL of its compliance short. A wall that only stretches,
// or one held across its thickness so that it cannot bend (KOF-630), lacks
// nothing. Empty for a quadratic mesh, a mixed shell/solid mesh, or a mesh
// without surface data. Needs the Rust module loaded. Throws on surface data
// whose triangles and face ids do not pair up, displacements that are not
// three per node, an element whose body is missing, or a body whose material
// is.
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

  const energies = strainEnergies(input, points, vid);

  // Each body's walls: the energy their bending lacks, and the wall that
  // lacks the most.
  const lacking: { missing: number; finding: WallFinding }[] = [];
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
    let worst: { missing: number; finding: WallFinding } | null = null;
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
    if (worst !== null) lacking.push({ missing, finding: worst.finding });
  }
  return flagged(lacking, energies);
}

// The solve's strain energy: `elastic` is the work the load did on the
// model, `total` counts the strain of free thermal expansion too.
interface StrainEnergies {
  elastic: number;
  total: number;
}

// Strain energies, relative to the model's total, that the solve's round-off
// can leave where there is none.
const ROUND_OFF = 1e-8;

function strainEnergies(
  input: ThinWallCheckInput,
  points: Float64Array,
  vid: VertexIndexer,
): StrainEnergies {
  const propertyById = new Map(input.properties.map((p) => [p.id, p]));
  const solids: Element[] = [];
  const materials: Material[] = [];
  for (const element of input.elements) {
    const property = propertyById.get(element.propertyId);
    if (!property)
      throw new Error(
        `Element ${element.id} names property ${element.propertyId}, which the model does not have`,
      );
    if (property.suppressed) continue;
    solids.push(element);
    materials.push(materialOf(property, input.materials));
  }
  const tets = Uint32Array.from(
    solids.flatMap((e) => e.nodeIds.map((id) => vid(id, "element"))),
  );
  const energy = (thermalStrain: Float64Array) =>
    solidStrainEnergy(
      points,
      input.displacements,
      tets,
      Float64Array.from(materials, (m) => m.young),
      Float64Array.from(materials, (m) => m.poisson),
      thermalStrain,
    );
  const total = energy(new Float64Array(solids.length));
  if (input.temperature === null) return { elastic: total, total };
  const { alpha, deltaT } = thermalInputs(
    evaluateFieldExpression,
    input.temperature,
    solids,
    input.materials,
    input.properties,
    points,
  );
  // ΔT is linear in a tetrahedron, so its value at the centre is the mean of
  // its corners'.
  const atCentre = alpha.map((expansion, e) => {
    const corners = tets.subarray(4 * e, 4 * e + 4);
    return (expansion * corners.reduce((sum, v) => sum + deltaT[v], 0)) / 4;
  });
  return { elastic: energy(atCentre), total };
}

// The bodies a warning names lack together this share of what the model lacks,
// so that one with a small part in it is not named beside the cause.
const NAMED_SHARE = 0.9;

// The bodies to warn of: none while the model as a whole lacks less than
// THIN_WALL_SHORTFALL of its compliance, else those that lack the most.
function flagged(
  lacking: readonly { missing: number; finding: WallFinding }[],
  { elastic, total }: StrainEnergies,
): ThinWallFinding[] {
  const missing = lacking.reduce((sum, body) => sum + body.missing, 0);
  if (missing <= ROUND_OFF * total) return [];
  const converged = elastic + missing;
  if (missing / converged < THIN_WALL_SHORTFALL) return [];
  const findings: ThinWallFinding[] = [];
  let named = 0;
  for (const body of [...lacking].sort((a, b) => b.missing - a.missing)) {
    if (named >= NAMED_SHARE * missing) break;
    findings.push({ ...body.finding, shortfall: body.missing / converged });
    named += body.missing;
  }
  return findings.sort((a, b) => a.bodyId - b.bodyId);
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
