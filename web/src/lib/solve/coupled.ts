// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Coupled solid-shell payload builder for the mixed solve (coupledRust.ts) and
// the coupled topology optimizer: a hand-mixed CTRIA3 + CTETRA model, or an
// all-solid model carrying a surface-to-point coupling. The auto-shell path
// (autoShell.ts) feeds the same assembler and reuses the coupling/BC packing
// here.

import {
  cornerCount,
  mapSurfaces,
  uniformStress,
  type ElementStress,
} from "../stressFields.js";
import type {
  BodyAcceleration,
  Element,
  Property,
  ModelLoads,
  VolumeModelData,
  SurfaceLoad,
} from "../../workers/solverTypes.js";
import { mixedCoupledMaterials } from "../coupledMaterials.js";
import { bodyMembership, tieLimit, tieMethod, tieSides } from "../tie.js";
import type { TieDefinition } from "../tie.js";
import {
  buildExplicitCoupledModel,
  concatCouplings,
  couplingDofMasks,
  couplingMpcCodes,
  dropCouplingsOnFixedNodes,
  tieCouplingProblem,
  type TieCouplingReport,
  type TieSurfaces,
} from "../shellize.js";
import { buildReferenceCouplings, referencePointIds } from "../coupling.js";
import { buildVertexIndexer, type VertexIndexer } from "../solveMeshPacking.js";
import { supportOwners, type SupportOwners } from "./reactions.js";
import { elementDensities } from "./bodyLoad.js";
import { elementOrderOf } from "./messageDefaults.js";
import { beamEndLoadRefusal } from "./refusals.js";
import {
  coupledFixedDofs,
  coupledLoads,
  solidFacesOutward,
  type CoupledDirichlet,
} from "./bcs.js";
import {
  beamArrays,
  beamEndFaces,
  beamJointCouplings,
  withBeamEndClamps,
  type BeamArrays,
} from "./beams.js";

export type SolveLog = (line: string) => void;

// Relaxation factor ψ for the shell↔solid MPC coupling (Lu, Zhang & Yang 2023,
// "A Relaxed MPC Method for Non-rigid Shell to Solid Coupling", J. Phys.: Conf.
// Ser. 2528 012064). ψ ∈ [0.5, 1]: 1 is the classical rigid MPC, < 1 relaxes the
// rotation transfer to avoid the artificial over-stiffening of a fully rigid tie.
// The rigid translation tie (mpc = 1 in the coupling set) is ψ-independent and is
// what restores displacement continuity across the shell/solid seam.
export const SHELL_SOLID_MPC_RELAXATION = 1.0;

// The coupling set as the coupled solve takes it (CSR arrays + per-coupling
// codes).
export interface EngineCoupling {
  ref: Int32Array;
  offsets: Int32Array;
  solid: Int32Array;
  mpc: Int32Array;
  dof_mask: Int32Array;
  weights?: Float64Array;
  relaxation: number;
}

// The essential BCs and loads as the coupled solve takes them
// (DOF = 6·pool+dof).
export interface EngineCoupledBcs {
  fixed_dofs: Int32Array;
  prescribed_dofs: Int32Array;
  prescribed_vals: Float64Array;
  load_dofs: Int32Array;
  load_vals: Float64Array;
}

type CouplingSet = ReturnType<typeof concatCouplings>;

export function engineCoupling(coupling: CouplingSet): EngineCoupling {
  return {
    ref: Int32Array.from(coupling.ref),
    offsets: Int32Array.from(coupling.offsets),
    solid: Int32Array.from(coupling.solid),
    mpc: Int32Array.from(couplingMpcCodes(coupling)),
    weights: coupling.weights ? Float64Array.from(coupling.weights) : undefined,
    dof_mask: Int32Array.from(couplingDofMasks(coupling)),
    relaxation: SHELL_SOLID_MPC_RELAXATION,
  };
}

export function engineCoupledBcs(
  dirichlet: CoupledDirichlet,
  loads: { load_dofs: number[]; load_vals: number[] },
): EngineCoupledBcs {
  return {
    fixed_dofs: Int32Array.from(dirichlet.fixed_dofs),
    prescribed_dofs: Int32Array.from(dirichlet.prescribed_dofs),
    prescribed_vals: Float64Array.from(dirichlet.prescribed_vals),
    load_dofs: Int32Array.from(loads.load_dofs),
    load_vals: Float64Array.from(loads.load_vals),
  };
}

// The model's tie connections in the form the coupled builders take: the two
// picked surfaces as vertex indices, and how far the tie reaches. This is the
// ONLY thing that joins distinct solid bodies in a coupled model — nothing is
// inferred from the geometry — so a payload with no connections leaves the
// bodies apart, exactly as the all-solid path does.
export function coupledTies(
  tieGroups: TieDefinition[] | undefined,
  elements: Element[],
  vid: VertexIndexer,
): TieSurfaces[] {
  if (!tieGroups || tieGroups.length === 0) return [];
  // The same side resolution the weld path uses (tieSides), so a connection
  // means the same thing whichever solver ends up carrying it.
  const bodyOf = bodyMembership(elements);
  return tieGroups.map((tie) => {
    const sides = tieSides(tie, bodyOf);
    return {
      name: tie.name,
      verticesA: sides.a.map((nodeId) => vid(nodeId, "tie surface")),
      verticesB: sides.b.map((nodeId) => vid(nodeId, "tie surface")),
      maxSeparation: tieLimit(tie),
    };
  });
}

// A coupled model (shells, or couplings) joins every tie connection by
// distributing couplings, whatever its method: the constraint (MPC) tie is
// solved by the all-solid path only (lib/solve/amg.ts). Say so for each
// constraint tie, rather than change its formulation without a word.
export function logCoupledTieMethods(
  tieGroups: TieDefinition[] | undefined,
  log: SolveLog,
): void {
  for (const tie of tieGroups ?? [])
    if (tieMethod(tie) === "mpc")
      log(
        `Tie "${tie.name}": joined by distributing couplings, as every tie is in a model ` +
          "with shells or couplings — the constraint (MPC) method applies to all-solid models",
      );
}

// Say what each tie connection contributed to a coupled model, and refuse one
// that contributed nothing. A declared connection that couples no node and shares
// none leaves the assembly split: the solve still runs and returns a
// plausible-looking but structurally wrong shape. This is the same refusal the
// all-solid weld path makes on its own reports (KOF-203) — a connection is a
// modelling statement, so failing to honour it is an error, not a silent skip.
export function reportTieCouplings(
  reports: TieCouplingReport[],
  log: SolveLog,
): void {
  for (const report of reports) {
    const problem = tieCouplingProblem(report);
    if (problem) throw new Error(problem);
    log(
      report.nCoupled === 0
        ? `Tie "${report.name}": already joined through ${report.nShared} shared node(s)`
        : `Tie "${report.name}": ${report.nCoupled} distributing coupling(s) onto ${report.nPartners} partner node(s) across a ${report.gap.toFixed(4)} mm gap${report.nShared > 0 ? `, ${report.nShared} node(s) already shared` : ""}`,
    );
    if (report.nUnmapped > 0)
      log(
        `Tie "${report.name}": ${report.nUnmapped} picked node(s) left untied — they are not in the solved model, for example on a wall idealised as shell`,
      );
  }
}

// Per-facet shell thickness from each CTRIA3 element's PSHELL property, in
// shell element order (matching the triangles handed to the coupled solve).
export function resolveMixedThicknesses(
  shellElements: Element[],
  properties: Property[],
): number[] {
  const propById = new Map(properties.map((p) => [p.id, p]));
  return shellElements.map((el) => {
    const prop = propById.get(el.propertyId);
    if (!prop)
      throw new Error(
        `mixed solve: shell element ${el.id} belongs to body ${el.propertyId}, ` +
          "which has no property — the model is inconsistent",
      );
    if (typeof prop.thickness !== "number" || prop.thickness <= 0)
      throw new Error(
        `mixed solve: property ${prop.id} has no positive shell thickness — ` +
          "shell (CTRIA3) elements require a thickness on their property",
      );
    return prop.thickness;
  });
}

// The mesh/coupling/BC/material payload the coupled solid-shell assembler
// takes, built from a store model — shared by the coupled SOLVE and the coupled
// topology optimizer (KOF-237), so both feed the assembler the identical model.
// The solve takes design elements as solid tets first (in `solidElements`
// order) then shell facets (in `shellElements` order), which is the same order
// the density/von-Mises fields come back in.
export interface CoupledEngineInputs {
  mesh: {
    vertices: Float64Array;
    tets: Int32Array;
    triangles: Int32Array;
    thicknesses: Float64Array;
    attributes: Int32Array;
    shell_attributes: Int32Array;
    // Beam elements over pool nodes (KOF-550); absent without beams.
    beams?: BeamArrays;
  };
  coupling: EngineCoupling;
  bcs: EngineCoupledBcs;
  // The tetrahedra's order: 1 linear, 2 quadratic.
  elementOrder: 1 | 2;
  // The loads of `bcs` again, split for a solver that integrates surface loads
  // itself (the Rust solve of quadratic elements): the point loads, with
  // reference-point moments and the loads on beam end faces, as 6·pool+dof
  // entries, and the loads on solid faces with their faces as pool indices.
  pointLoads: Pick<EngineCoupledBcs, "load_dofs" | "load_vals">;
  poolSurfaceLoads: SurfaceLoad[];
  matJson: string;
  // `mat.solid` of matJson: one material per 1-based `mesh.attributes` value.
  solidMaterials: { young_modulus: number; poisson_ratio: number }[];
  // The solids' weight and inertia; the route refuses them beside shells or
  // beams, whose solve does not take them.
  bodyLoad: { densities: Float64Array; acceleration: BodyAcceleration } | null;
  model: ReturnType<typeof buildExplicitCoupledModel>;
  solidElements: Element[];
  shellElements: Element[];
  beamElements: Element[];
  solidMaterialNames: string[];
  shellMaterialNames: string[];
  couplingCount: number;
  declaredCouplings: number;
}

// Build the coupled-assembler inputs for a hand-mixed shell+solid model (explicit
// CTRIA3 shells alongside CTETRA solids). The CTRIA3 elements become DKT shell
// facets (per-facet thickness from their PSHELL property), the CTETRA elements
// the solid tets, and the two domains are joined by RBE3 distributing couplings
// re-derived from proximity — the same pipeline the auto-shell path uses, only
// with the shells given explicitly instead of idealised from thin solid walls.
//
// A model with beams (CBEAM) comes here too: the beams join the solid tets in
// place of shell facets, each beam end joined to a solid face by a
// distributing coupling (payload.beamJoints), and supports and loads on a
// beam end face act on its end node.
//
// An ALL-SOLID model comes here too when it carries a surface-to-point coupling:
// an RBE2/RBE3 constraint only exists in this assembler, and it is happy with
// zero shell triangles. Nothing else about the path changes — the shell arrays
// are simply empty.
export const buildCoupledEngineInputs = (
  payload: VolumeModelData,
  log: SolveLog,
): CoupledEngineInputs => buildCoupledEngineModel(payload, log).inputs;

// What the inputs hold of one load case.
export type CoupledEngineLoads = Pick<
  CoupledEngineInputs,
  "elementOrder" | "bcs" | "pointLoads" | "poolSurfaceLoads"
>;

// The inputs, and what they hold of the same model under other loads (a load
// case, KOF-685).
export interface CoupledEngineModel {
  inputs: CoupledEngineInputs;
  loadsUnder: (loads: ModelLoads) => CoupledEngineLoads;
}

export function buildCoupledEngineModel(
  payload: VolumeModelData,
  log: SolveLog,
): CoupledEngineModel {
  const { nodes, elements, materials, properties, constraints } = payload;

  const shellElements = elements.filter((e) => e.type === "CTRIA3");
  const beamElements = elements.filter((e) => e.type === "CBEAM");
  const solidElements = elements.filter(
    (e) => e.type !== "CTRIA3" && e.type !== "CBEAM",
  );
  const nonTet = solidElements.find((e) => e.type !== "CTETRA");
  if (nonTet)
    throw new Error(
      `mixed solve: solid element ${nonTet.id} is a ${nonTet.type} — the coupled ` +
        "solid-shell solver supports CTETRA solids only; mesh the solid bodies as tetrahedra",
    );
  if (solidElements.length === 0)
    throw new Error(
      "mixed solve: no solid (CTETRA) elements — a mixed model needs at least one solid body",
    );

  const vid = buildVertexIndexer(nodes);
  const verts = new Array<number>(3 * nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    verts[3 * i] = nodes[i].x;
    verts[3 * i + 1] = nodes[i].y;
    verts[3 * i + 2] = nodes[i].z;
  }
  const solidTets: number[] = [];
  for (const el of solidElements) {
    if (el.nodeIds.length !== 4)
      throw new Error(
        `CTETRA element ${el.id} has ${el.nodeIds.length} nodes — expected 4`,
      );
    for (const nid of el.nodeIds) solidTets.push(vid(nid, "CTETRA element"));
  }
  const shellTris: number[] = [];
  for (const el of shellElements) {
    if (el.nodeIds.length !== 3)
      throw new Error(
        `CTRIA3 element ${el.id} has ${el.nodeIds.length} nodes — expected 3`,
      );
    for (const nid of el.nodeIds) shellTris.push(vid(nid, "CTRIA3 element"));
  }
  const thicknesses = resolveMixedThicknesses(shellElements, properties);

  // Reference points belong to no element, so they enter the pool explicitly;
  // so do beam nodes, which belong to no tet or shell facet.
  const couplings = payload.couplings ?? [];
  const refIds = referencePointIds(couplings);
  const beamNodeIds = new Set(beamElements.flatMap((e) => e.nodeIds));
  const model = buildExplicitCoupledModel(
    verts,
    solidTets,
    shellTris,
    thicknesses,
    {
      ties: coupledTies(payload.tieGroups, elements, vid),
      referencePoints: [
        ...[...refIds].map((nodeId) => vid(nodeId, "coupling reference point")),
        ...[...beamNodeIds].map((nodeId) => vid(nodeId, "beam node")),
      ],
    },
  );
  logCoupledTieMethods(payload.tieGroups, log);
  reportTieCouplings(model.tieReports, log);

  const poolOf = (nodeId: number): number => {
    const pi = model.poolOfVertex.get(vid(nodeId, "coupled bc/load"));
    if (pi === undefined)
      throw new Error(
        `mixed solve: node ${nodeId} carries a boundary condition or load but is not part of ` +
          "any shell or solid element — the model is inconsistent",
      );
    return pi;
  };
  const refPoolIndices = new Set([...refIds].map((nodeId) => poolOf(nodeId)));
  const isRefPoint = (pi: number) => refPoolIndices.has(pi);
  const isShell = (pi: number) => model.shellPoolIndex.has(pi);
  const beamPool = new Set([...beamNodeIds].map((nodeId) => poolOf(nodeId)));
  const isBeam = (pi: number) => beamPool.has(pi);
  // Shell and beam nodes and reference points carry rotations, and take a
  // nodal moment.
  const hasRotations = (pi: number) =>
    isShell(pi) || isRefPoint(pi) || isBeam(pi);
  const positionOf = (nodeId: number): [number, number, number] => {
    const node = nodes[vid(nodeId, "beam node")];
    return [node.x, node.y, node.z];
  };
  const beamEnds = beamEndFaces(elements, properties, positionOf);
  const dirichlet = coupledFixedDofs(
    withBeamEndClamps(constraints, beamEnds),
    poolOf,
    isShell,
    (pi) => isRefPoint(pi) || isBeam(pi),
  );
  // A clamped or driven shell node that also sits within coupling range of the
  // solid would be both constrained and a distributing-coupling dependent: two
  // constraints on one DOF, which the solve refuses (#377/KOF-210). The BC
  // wins; drop the coupling on those nodes.
  const couplingPoolOf = (nodeId: number, context: string) => {
    const pi = model.poolOfVertex.get(vid(nodeId, context));
    if (pi === undefined)
      throw new Error(
        `${context}: node ${nodeId} is not part of the solved model — re-pick the ` +
          "coupled surface, or delete the coupling.",
      );
    return pi;
  };
  const coupling = concatCouplings(
    concatCouplings(
      dropCouplingsOnFixedNodes(model.coupling, [
        ...dirichlet.fixed_dofs,
        ...dirichlet.prescribed_dofs,
      ]),
      buildReferenceCouplings(couplings, couplingPoolOf),
    ),
    beamJointCouplings(payload.beamJoints ?? [], beamEnds, couplingPoolOf),
  );
  const beamEndOf = (nodeId: number) => beamEnds.get(nodeId);
  const facets = shellElements.map((element) => element.nodeIds);
  const elementOrder = tetOrder(elementOrderOf(payload));
  const loadsUnder = ({ loads, surfaceLoads }: ModelLoads) => {
    const bcs = engineCoupledBcs(
      dirichlet,
      coupledLoads(
        loads,
        solidFacesOutward(surfaceLoads, elements, nodes, vid),
        poolOf,
        hasRotations,
        nodes,
        vid,
        facets,
        beamEndOf,
      ),
    );
    const { onBeamEnds, onSolidFaces } = splitBeamEndLoads(
      surfaceLoads,
      elementOrder,
    );
    const pointLoads = coupledLoads(
      loads,
      onBeamEnds,
      poolOf,
      hasRotations,
      nodes,
      vid,
      [],
      beamEndOf,
    );
    return {
      elementOrder,
      bcs,
      pointLoads: {
        load_dofs: Int32Array.from(pointLoads.load_dofs),
        load_vals: Float64Array.from(pointLoads.load_vals),
      },
      poolSurfaceLoads: onSolidFaces.map((surfaceLoad) => ({
        ...surfaceLoad,
        faces: surfaceLoad.faces.map((face) => face.map(poolOf)),
      })),
    };
  };
  const {
    mat,
    solidAttributes,
    shellAttributes,
    solidMaterialNames,
    shellMaterialNames,
  } = mixedCoupledMaterials(
    materials,
    properties,
    shellElements,
    solidElements,
  );

  const inputs = {
    mesh: {
      vertices: Float64Array.from(model.pool),
      tets: Int32Array.from(model.tets),
      triangles: Int32Array.from(model.triangles),
      thicknesses: Float64Array.from(model.thicknesses),
      attributes: Int32Array.from(solidAttributes),
      shell_attributes: Int32Array.from(shellAttributes),
      ...(beamElements.length > 0
        ? {
            beams: beamArrays(beamElements, properties, materials, poolOf),
          }
        : {}),
    },
    coupling: engineCoupling(coupling),
    ...loadsUnder(payload),
    matJson: JSON.stringify(mat),
    solidMaterials: mat.solid,
    bodyLoad: payload.acceleration
      ? {
          densities: elementDensities(solidElements, materials, properties),
          acceleration: payload.acceleration,
        }
      : null,
    model,
    solidElements,
    shellElements,
    beamElements,
    solidMaterialNames,
    shellMaterialNames,
    couplingCount: coupling.ref.length,
    declaredCouplings: couplings.length,
  };
  return { inputs, loadsUnder };
}

// The order of a model's tetrahedra, as the coupled solve takes it.
function tetOrder(order: number): 1 | 2 {
  if (order === 1 || order === 2) return order;
  throw new Error(
    `mixed solve: element order ${order} — expected 1 (linear) or 2 (quadratic)`,
  );
}

// The surface loads on beam end faces and those on solid faces, which a
// quadratic solve applies apart (beamEndLoadRefusal). At order 1 every load
// reaches the solve through `bcs` instead.
function splitBeamEndLoads(
  surfaceLoads: SurfaceLoad[] | undefined,
  elementOrder: number,
): { onBeamEnds: SurfaceLoad[]; onSolidFaces: SurfaceLoad[] } {
  const refusal = beamEndLoadRefusal(surfaceLoads, elementOrder);
  if (refusal !== null) throw new Error(refusal);
  const onBeamEnds: SurfaceLoad[] = [];
  const onSolidFaces: SurfaceLoad[] = [];
  for (const surfaceLoad of surfaceLoads ?? []) {
    const beamEnds = surfaceLoad.faces.filter((face) => face.length === 1);
    if (beamEnds.length === 0) onSolidFaces.push(surfaceLoad);
    else if (beamEnds.length === surfaceLoad.faces.length)
      onBeamEnds.push(surfaceLoad);
  }
  return { onBeamEnds, onSolidFaces };
}

// The owners of a coupled solve built by buildCoupledEngineInputs: each held
// node's pool node, as its constraints reach the solve — a clamped beam end
// with its rotations, so its support reports the moment it takes.
export function coupledSupportOwners(
  payload: Pick<
    VolumeModelData,
    "nodes" | "constraints" | "elements" | "properties"
  >,
  model: CoupledEngineInputs["model"],
): SupportOwners {
  const vid = buildVertexIndexer(payload.nodes);
  const ends = beamEndFaces(payload.elements, payload.properties, (nodeId) => {
    const node = payload.nodes[vid(nodeId, "beam node")];
    return [node.x, node.y, node.z];
  });
  const held = withBeamEndClamps(payload.constraints, ends);
  return supportOwners(held, model.pool.length / 3, (nodeId) => {
    const pool = model.poolOfVertex.get(vid(nodeId, "support reaction"));
    if (pool === undefined)
      throw new Error(
        `support reactions: node ${nodeId} is held but is not part of the solved model`,
      );
    return pool;
  });
}

// Map a coupled-assembler result back onto the store model. Displacements: every
// store node maps to its pool node (solid and shell store nodes both live in the
// pool). Von Mises: one solid-tet value per CTETRA and one shell-facet value per
// CTRIA3, in the order they crossed the WASM boundary (solid tets first, then
// shell triangles) — walk the original element list and pull from whichever
// field the element type selects. A beam (CBEAM) has no solid or shell stress:
// its stress follows from its section forces at points of its section
// (kofem_fem::beam::SectionStress), so its entry is NaN, no value, here.
export function mapMixedResult(
  payload: Pick<VolumeModelData, "nodes" | "elements">,
  model: CoupledEngineInputs["model"],
  result: {
    displacements: Float64Array;
    // Absent from the all-solid solve, which carries no rotations.
    rotations?: Float64Array;
    von_mises_tets: Float64Array;
    von_mises_tris: Float64Array;
  },
): {
  displacements: Float64Array;
  vonMises: Float64Array;
  rotations?: Float64Array;
} {
  const { nodes, elements } = payload;
  const displacements = new Float64Array(3 * nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    // A node in no element is not part of the solve; it stays at rest (u = 0).
    const pi = model.poolOfVertex.get(i);
    if (pi === undefined) continue;
    displacements[3 * i] = result.displacements[3 * pi];
    displacements[3 * i + 1] = result.displacements[3 * pi + 1];
    displacements[3 * i + 2] = result.displacements[3 * pi + 2];
  }
  const vonMises = new Float64Array(elements.length);
  let solidIdx = 0,
    shellIdx = 0;
  for (let e = 0; e < elements.length; e++) {
    const type = elements[e].type;
    vonMises[e] =
      type === "CBEAM"
        ? Number.NaN
        : type === "CTRIA3"
          ? result.von_mises_tris[shellIdx++]
          : result.von_mises_tets[solidIdx++];
  }
  // A beam's section turns with its axis (KOF-552); no other node's
  // rotation is drawn.
  const beamNodes = new Set(
    elements.filter((e) => e.type === "CBEAM").flatMap((e) => e.nodeIds),
  );
  if (beamNodes.size === 0) return { displacements, vonMises };
  if (!result.rotations)
    throw new Error(
      "the model has beams, but its solve returned no rotations to turn their sections with",
    );
  const solved = result.rotations;
  const rotations = new Float64Array(3 * nodes.length).fill(Number.NaN);
  nodes.forEach((node, i) => {
    const pi = model.poolOfVertex.get(i);
    if (!beamNodes.has(node.id) || pi === undefined) return;
    rotations.set(solved.subarray(3 * pi, 3 * pi + 3), 3 * i);
  });
  return { displacements, vonMises, rotations };
}

// The stress tensors of a mixed solve in element order, surface by surface:
// solid tets and shell facets interleaved as mapMixedResult interleaves their
// von Mises. Apart from it because the stored reference results
// (web/tests/fixtures/engine-solves) carry no tensors.
export function mapMixedStress(
  payload: Pick<VolumeModelData, "elements">,
  result: { stress_tets: Float64Array; stress_tris: ElementStress },
): ElementStress {
  const { elements } = payload;
  if (!elements.some(({ type }) => type === "CTRIA3"))
    return uniformStress(
      interleaveTensors(elements, result.stress_tets, result.stress_tris.top),
    );
  return mapSurfaces((surface) =>
    interleaveTensors(
      elements,
      result.stress_tets,
      result.stress_tris[surface],
    ),
  );
}

// The corner tensors of every element in element order, taken from the solid
// tensors for a solid element and from the shell tensors for a shell facet,
// each in the order its kind crossed the WASM boundary; NaN on a beam, as in
// mapMixedResult.
export function interleaveTensors(
  elements: readonly Pick<Element, "type" | "nodeIds">[],
  solid: Float64Array,
  shell: Float64Array,
): Float64Array {
  const corners = elements.reduce((n, el) => n + cornerCount(el), 0);
  const out = new Float64Array(6 * corners);
  let solidAt = 0,
    shellAt = 0,
    outAt = 0;
  for (const element of elements) {
    const size = 6 * cornerCount(element);
    if (element.type === "CBEAM") {
      out.fill(Number.NaN, outAt, outAt + size);
      outAt += size;
      continue;
    }
    const onShell = element.type === "CTRIA3";
    const from = onShell ? shell : solid;
    const at = onShell ? shellAt : solidAt;
    if (at + size > from.length)
      throw new Error(
        `the solve returned ${from.length / 6} ${onShell ? "shell" : "solid"} corner stress tensors, too few for the mesh's elements`,
      );
    out.set(from.subarray(at, at + size), outAt);
    outAt += size;
    if (onShell) shellAt += size;
    else solidAt += size;
  }
  for (const [name, from, used] of [
    ["solid", solid, solidAt],
    ["shell", shell, shellAt],
  ] as const)
    if (used !== from.length)
      throw new Error(
        `the solve returned ${from.length / 6} ${name} corner stress tensors, but the mesh's elements have ${used / 6}`,
      );
  return out;
}
