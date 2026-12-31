// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Auto-shell: a body the user marked "Shell" has its thin walls idealised to a
// mid-surface shell mesh. At mesh time this produces the stored mixed CTRIA3 +
// CTETRA model; at solve time (an all-tet model whose Shell body was not yet
// idealised) it builds the coupled or pure-shell solve inputs and maps the
// result back onto the original mesh. The mid-surface extraction itself lives
// in shellize.ts.

import {
  concatTensors,
  cornerCount,
  mapSurfaces,
  type ElementStress,
} from "../stressFields.js";
import type {
  Element,
  ModelLoads,
  Node,
  Property,
  SurfaceLoad,
  VolumeSolveModel,
} from "../../workers/solverTypes.js";
import type { ShellMesh } from "./contracts.js";
import { coupledDomainMaterials } from "../coupledMaterials.js";
import { requireShellBodyMaterial, shellSections } from "../shellSections.js";
import { buildReferenceCouplings, referencePointIds } from "../coupling.js";
import {
  extractThinWallShells,
  shellThinWallRule,
  shellBodyTets,
  buildCoupledModel,
  buildShellTransitionModel,
  dropCouplingsOnFixedNodes,
  isShellPoolIndex,
  concatCouplings,
  type CoupledModel,
  type ShellizeMesh,
  type ShellExtraction,
  type Vec3,
} from "../shellize.js";
import { buildVertexIndexer, type VertexIndexer } from "../solveMeshPacking.js";
import { tr } from "../../i18n/useLocale.js";
import { refusalMessages } from "../../i18n/messages/refusals.js";
import {
  ModelRefusal,
  SHELL_MODEL_ORDER,
  shellTieRefusal,
} from "./refusals.js";
import { supportOwners, type SupportOwners } from "./reactions.js";
import { curvedWallPressures } from "./wallPressure.js";
import {
  coupledFixedDofs,
  coupledLoads,
  coupledToShellDirichlet,
  coupledToShellPointLoads,
  solidFacesOutward,
  type ShellDirichlet,
} from "./bcs.js";
import {
  coupledTies,
  logCoupledTieMethods,
  engineCoupledBcs,
  engineCoupling,
  reportTieCouplings,
  type EngineCoupledBcs,
  type EngineCoupling,
  type SolveLog,
} from "./coupled.js";
import {
  mapToShellNodes,
  maxFacetStressPerNode,
  meanFacetTensorPerNode,
  shellStressAtCentroid,
  shellTensorsAtCorners,
  type ShellNodeMap,
} from "./shellMapping.js";

export interface SolveFields {
  displacements: Float64Array;
  vonMises: Float64Array;
}

// The bodies marked Shell that take part in the analysis. A suppressed body was
// left out of the mesh, so its element type no longer applies.
// A shell edge load takes the OPT membrane's drilling moments, computed on
// the edge of its shell facets (KOF-575). The wall's solid edges reach the
// idealised mid-surface only through their nearest nodes, so no mid-surface
// edge stands for them, and an edge load there is refused.
function refuseEdgeLoadsOnShell(
  surfaceLoads: SurfaceLoad[] | undefined,
  onShell: (nodeId: number) => boolean,
): void {
  for (const load of surfaceLoads ?? []) {
    const onEdge = load.faces.some(
      (face) => face.length === 2 && face.some(onShell),
    );
    if (!onEdge) continue;
    if (load.name === undefined)
      throw new Error("surface load: an edge load without a name");
    throw new Error(tr(refusalMessages).edgeLoadOnIdealisedShell(load.name));
  }
}

export function shellMarkedBodies(properties: Property[]): Property[] {
  return properties.filter(
    (p) => p.discretization === "shell" && !p.suppressed,
  );
}

// The thin-wall extraction idealises one body per model (extractThinWallShells).
// Marking a second would leave it solid behind the user's back — refuse instead.
export function requireOneShellBody(shellBodyIds: Set<number>): void {
  if (shellBodyIds.size > 1)
    throw new ModelRefusal(
      "several-shell-bodies",
      tr(refusalMessages).severalShellBodies([...shellBodyIds].join(", ")),
    );
}

// Flat 0-based mesh for the shellize pipeline, built from the store model.
export function buildShellizeMesh(
  nodes: Node[],
  tetElements: Element[],
  surfaceTriangles: [number, number, number][],
  surfaceFaceIds: number[],
  vid: VertexIndexer,
): ShellizeMesh {
  const verts = new Array<number>(3 * nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    verts[3 * i] = nodes[i].x;
    verts[3 * i + 1] = nodes[i].y;
    verts[3 * i + 2] = nodes[i].z;
  }
  const tet: number[] = [];
  const body: number[] = [];
  for (const el of tetElements) {
    for (const nid of el.nodeIds) tet.push(vid(nid, "shellize tet"));
    body.push(el.propertyId);
  }
  const surfTri: number[] = [];
  const surfFace: number[] = [];
  for (let t = 0; t < surfaceTriangles.length; t++) {
    const [triA, triB, triC] = surfaceTriangles[t];
    surfTri.push(
      vid(triA, "surface tri"),
      vid(triB, "surface tri"),
      vid(triC, "surface tri"),
    );
    surfFace.push(surfaceFaceIds[t]);
  }
  return { V: verts, tet, body, surfTri, surfFace };
}

// Position of vertex `index` of the flat shellize mesh.
function vertexOf(mesh: ShellizeMesh, index: number): Vec3 {
  return [mesh.V[3 * index], mesh.V[3 * index + 1], mesh.V[3 * index + 2]];
}

// Append forces on local shell nodes to coupled-form (6·pool+dof) loads.
function addShellForces(
  loads: { load_dofs: number[]; load_vals: number[] },
  forces: Map<number, Vec3>,
  poolOfShellNode: (local: number) => number,
): void {
  for (const [local, force] of forces) {
    const pool = poolOfShellNode(local);
    for (let axis = 0; axis < 3; axis++) {
      if (force[axis] === 0) continue;
      loads.load_dofs.push(6 * pool + axis);
      loads.load_vals.push(force[axis]);
    }
  }
}

// Extract the Shell body's thin walls, refusing loudly when the body carries
// none — a Shell choice is never silently solved as solid.
function extractShellsOrThrow(
  mesh: ShellizeMesh,
  shellBodyIds: Set<number>,
): ShellExtraction {
  const shells = extractThinWallShells(mesh, {
    maxWall: shellThinWallRule().max_wall,
    shellBodyIds,
  });
  if (shells.shellBody < 0)
    throw new Error(
      tr(refusalMessages).shellNoThinWalls([...shellBodyIds].join(", ")),
    );
  return shells;
}

// The surface arrays pair one CAD face id with each surface triangle. Arrays of
// different lengths are corrupt data, not a model without shells.
function requireMatchingSurface(
  surfaceTriangles: [number, number, number][],
  surfaceFaceIds: number[],
): void {
  if (surfaceFaceIds.length !== surfaceTriangles.length)
    throw new Error(
      tr(refusalMessages).surfaceInconsistent(
        surfaceTriangles.length,
        surfaceFaceIds.length,
      ),
    );
}

// 'Body 2 is marked "Shell"' — the Shell bodies an error is about.
function shellBodiesMarked(shellBodyIds: Set<number>): string {
  return tr(refusalMessages).shellBodiesMarked(
    [...shellBodyIds].join(", "),
    shellBodyIds.size,
  );
}

// The all-tet model with the surface mesh the solve-time idealisation needs.
// A Shell body is never solved as solid, so a model the idealisation cannot
// take is refused with the reason (KOF-352).
function tetShellizeInput(
  payload: VolumeSolveModel,
  shellBodyIds: Set<number>,
): {
  tetElements: Element[];
  surfaceTriangles: [number, number, number][];
  surfaceFaceIds: number[];
} {
  const { elements, surfaceTriangles, surfaceFaceIds } = payload;
  const marked = shellBodiesMarked(shellBodyIds);
  if (!surfaceTriangles || !surfaceFaceIds || surfaceTriangles.length === 0)
    throw new Error(tr(refusalMessages).shellNoSurfaceMesh(marked));
  requireMatchingSurface(surfaceTriangles, surfaceFaceIds);
  const tetElements = elements.filter((e) => e.type === "CTETRA");
  const others = elements.length - tetElements.length;
  if (others > 0)
    throw new Error(tr(refusalMessages).shellHexMesh(marked, others));
  return { tetElements, surfaceTriangles, surfaceFaceIds };
}

// ── Mesh-time idealisation (#397) ─────────────────────────────────────────────

export interface MeshTimeShellModel {
  nodes: Node[];
  elements: Element[];
  properties: Property[];
  surfaceTriangles: [number, number, number][];
  surfaceFaceIds: number[];
}

// Idealise the Shell-marked body into a mid-surface shell mesh and
// return the mixed model to store: the coupled node pool, the retained solid tets
// as CTETRA, and the collapsed wall facets as CTRIA3. Thickness is per SECTION —
// detectWallPairs measures each wall pair separately, so one PSHELL property is
// emitted per distinct wall thickness and each facet references its own (the same
// scheme the offline crane generator uses). Solid bodies keep their existing
// property ids, so material assignments survive the mesh. Returns null when the
// idealisation does not apply (no Shell body, no surface mesh, or non-tet
// elements), leaving the caller's all-solid mesh in place; the solve then
// refuses the Shell body with the reason (tetShellizeInput). Throws on surface
// arrays of different lengths, and when the Shell body has no thin wall.
export function buildMeshTimeShellModel(
  nodes: Node[],
  elements: Element[],
  surfaceTriangles: [number, number, number][],
  surfaceFaceIds: number[],
  shellBodyIds: Set<number>,
  properties: Property[],
  log: SolveLog,
): MeshTimeShellModel | null {
  if (shellBodyIds.size === 0) return null;
  requireOneShellBody(shellBodyIds);
  if (surfaceTriangles.length === 0) return null;
  requireMatchingSurface(surfaceTriangles, surfaceFaceIds);
  const tetElements = elements.filter((e) => e.type === "CTETRA");
  if (tetElements.length !== elements.length) return null;
  const [shellBodyId] = shellBodyIds;
  requireShellBodyMaterial(properties, shellBodyId);

  const vid = buildVertexIndexer(nodes);
  const mesh = buildShellizeMesh(
    nodes,
    tetElements,
    surfaceTriangles,
    surfaceFaceIds,
    vid,
  );
  // No ties here: this runs at MESH time, before any surface can have been
  // picked. It only needs the pool's node/element layout — the couplings are
  // rebuilt at solve time from the connections the user defined by then.
  const transition = buildShellTransitionModel(
    mesh,
    extractShellsOrThrow(mesh, shellBodyIds),
  );
  const { model, shells } = transition;
  if (shells.shellBody !== shellBodyId)
    throw new Error(
      `mesh-time shell: body ${shellBodyId} was marked "Shell" but the idealisation returned body ${shells.shellBody}`,
    );

  // Nodes: the coupled pool (solid nodes first, then the shell mid-surface nodes).
  const poolNodes: Node[] = [];
  for (let i = 0; i < model.pool.length / 3; i++)
    poolNodes.push({
      id: i,
      x: model.pool[3 * i],
      y: model.pool[3 * i + 1],
      z: model.pool[3 * i + 2],
    });

  // Properties: one PSHELL per distinct wall thickness (lib/shellSections).
  const sections = shellSections(
    properties,
    model.thicknesses.map((thickness) => ({
      body: shells.shellBody,
      thickness,
    })),
  );

  // Elements: retained solid tets (their body's property) then the shell facets
  // (their thickness's PSHELL).
  const outElements: Element[] = [];
  for (let e = 0; e < model.tets.length / 4; e++)
    outElements.push({
      id: outElements.length,
      type: "CTETRA",
      nodeIds: [
        model.tets[4 * e],
        model.tets[4 * e + 1],
        model.tets[4 * e + 2],
        model.tets[4 * e + 3],
      ],
      propertyId: model.tetBody[e],
    });
  for (let t = 0; t < model.triangles.length / 3; t++) {
    const pid = sections.propertyOf(shells.shellBody, model.thicknesses[t]);
    outElements.push({
      id: outElements.length,
      type: "CTRIA3",
      nodeIds: [
        model.triangles[3 * t],
        model.triangles[3 * t + 1],
        model.triangles[3 * t + 2],
      ],
      propertyId: pid,
    });
  }

  const { surfaceTriangles: poolSurfTris, surfaceFaceIds: poolSurfFaces } =
    rebuildPoolSurface(
      model,
      shells,
      Array.from(
        { length: transition.mesh.surfFace.length },
        (_, index) =>
          transition.mesh.surfTri.slice(3 * index, 3 * index + 3) as [
            number,
            number,
            number,
          ],
      ),
      transition.mesh.surfFace,
    );

  const thkList = sections.thicknesses.map((t) => `${t} mm`).join(", ");
  log(
    `[auto-shell] body ${shells.shellBody}: ${shells.walls.length} thin walls → ` +
      `${model.shellPool.length} shell nodes, ${model.triangles.length / 3} facets ` +
      `(${sections.thicknesses.length} thickness section(s): ${thkList}), ` +
      `${model.tets.length / 4} solid tets retained, ${model.coupling.ref.length} couplings`,
  );

  return {
    nodes: poolNodes,
    elements: outElements,
    properties: sections.properties,
    surfaceTriangles: poolSurfTris,
    surfaceFaceIds: poolSurfFaces,
  };
}

// Surface mesh of the coupled pool, so face picking keeps working after the
// idealisation. Two sources: every shell facet is itself a surface (its OCC face
// is the wall it came from), and the retained solid keeps those original surface
// triangles whose nodes all survived into the solid pool. Faces of the solid that
// were only exposed by removing the wall tets have no CAD face and are left
// out — they are internal to the idealisation, not pickable CAD geometry.
export function rebuildPoolSurface(
  model: CoupledModel,
  shells: ShellExtraction,
  surfaceTriangles: [number, number, number][],
  surfaceFaceIds: number[],
): {
  surfaceTriangles: [number, number, number][];
  surfaceFaceIds: number[];
} {
  const outTris: [number, number, number][] = [];
  const outFaces: number[] = [];
  for (let t = 0; t < surfaceTriangles.length; t++) {
    const [a, b, c] = surfaceTriangles[t];
    const pa = model.solidPool.get(a),
      pb = model.solidPool.get(b),
      pc = model.solidPool.get(c);
    if (pa === undefined || pb === undefined || pc === undefined) continue;
    outTris.push([pa, pb, pc]);
    outFaces.push(surfaceFaceIds[t]);
  }
  for (let t = 0; t < shells.shellTris.length / 3; t++) {
    outTris.push([
      model.shellPool[shells.shellTris[3 * t]],
      model.shellPool[shells.shellTris[3 * t + 1]],
      model.shellPool[shells.shellTris[3 * t + 2]],
    ]);
    outFaces.push(shells.shellTriSrc[t]);
  }
  return { surfaceTriangles: outTris, surfaceFaceIds: outFaces };
}

// ── Solve-time auto-shell coupled to the solid bodies (→ Rust mixed solve) ────

// Map pool displacements onto every original store node: solid nodes directly,
// the shelled body's nodes from their nearest mid-surface node (`shellNodes`
// gives its pool index).
export function mapCoupledDisplacements(
  rd: Float64Array,
  nodes: Node[],
  model: CoupledModel,
  shellNodes: ShellNodeMap,
): Float64Array {
  const displacements = new Float64Array(3 * nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const rp = model.refPool.get(i);
    const sp = rp !== undefined ? rp : model.solidPool.get(i);
    const pi = sp !== undefined ? sp : shellNodes.ofNode(nodes[i].id);
    displacements[3 * i] = rd[3 * pi];
    displacements[3 * i + 1] = rd[3 * pi + 1];
    displacements[3 * i + 2] = rd[3 * pi + 2];
  }
  return displacements;
}

// Von Mises per ORIGINAL element. Solid tets map 1:1 in the order they were
// appended to the pool (every element that is NOT inside a shelled-body wall,
// which now includes the shelled body's retained base tets). The wall elements of
// the shelled body take the stress of the shell node nearest their centroid — per
// shell node, the worst adjacent facet's surface stress. The append order in
// buildCoupledModel is the element iteration order below, so a single `solidIdx`
// cursor over vmTets stays aligned as long as we consume it for exactly the
// non-wall elements.
export function mapCoupledVonMises(
  vmTets: Float64Array,
  vmTris: Float64Array,
  elements: Element[],
  model: CoupledModel,
  shellNodes: ShellNodeMap,
  shellBody: number,
  wallTets: Set<number>,
): Float64Array {
  const vmByShellNode = maxFacetStressPerNode(model.triangles, vmTris);
  const vonMises = new Float64Array(elements.length);
  let solidIdx = 0;
  for (let e = 0; e < elements.length; e++) {
    // Solid tet (any other body, or the shelled body's retained base) → 1:1.
    // Only the shelled body's wall tets are represented by shells.
    if (!(elements[e].propertyId === shellBody && wallTets.has(e))) {
      vonMises[e] = vmTets[solidIdx++];
    } else {
      vonMises[e] = shellStressAtCentroid(
        elements[e],
        shellNodes.ofElement(elements[e]),
        vmByShellNode,
        "stress mapping",
      );
    }
  }
  return vonMises;
}

// The corner stress tensors of the coupled solve per original element, on
// each surface: a solid tet takes its own, a wall tet of the shelled body at
// each corner the mean tensor of the shell node nearest it, walked in the order
// mapCoupledVonMises walks them.
export function mapCoupledStress(
  stressTets: Float64Array,
  stressTris: ElementStress,
  elements: Element[],
  model: CoupledModel,
  shellNodes: ShellNodeMap,
  shellBody: number,
  wallTets: Set<number>,
): ElementStress {
  return mapSurfaces((surface) => {
    const byShellNode = meanFacetTensorPerNode(
      model.triangles,
      stressTris[surface],
    );
    const parts: Float64Array[] = [];
    let solidAt = 0;
    for (let e = 0; e < elements.length; e++) {
      const size = 6 * cornerCount(elements[e]);
      if (!(elements[e].propertyId === shellBody && wallTets.has(e))) {
        if (solidAt + size > stressTets.length)
          throw new Error(
            "stress mapping: the solve returned too few solid corner tensors",
          );
        parts.push(stressTets.subarray(solidAt, solidAt + size));
        solidAt += size;
      } else
        parts.push(
          shellTensorsAtCorners(
            elements[e],
            shellNodes.ofNode,
            byShellNode,
            "stress mapping",
          ),
        );
    }
    return concatTensors(parts);
  });
}

// The coupled-assembler inputs of an auto-shell model, plus the mapping of the
// pool result back onto the original store mesh.
export interface AutoCoupledSolve {
  mesh: {
    vertices: Float64Array;
    tets: Int32Array;
    triangles: Int32Array;
    thicknesses: Float64Array;
    // 1-based indices into `mat.solid` per tet and `mat.shell` per facet.
    attributes: Int32Array;
    shell_attributes: Int32Array;
  };
  coupling: EngineCoupling;
  bcs: EngineCoupledBcs;
  // The boundary conditions of the same model under a load case (KOF-685).
  bcsUnder: (loads: ModelLoads) => EngineCoupledBcs;
  matJson: string;
  elementOrder: typeof SHELL_MODEL_ORDER;
  // The body (property id) of each pool tet and shell facet, and the pool
  // nodes that carry rotations (shell nodes, reference points): what the
  // rigid-body check reads (lib/solve/rigidBody.ts).
  tetBodies: number[];
  triangleBodies: number[];
  rotationalPool: number[];
  // Which support holds each pool DOF, through the same mapping as the BCs.
  supports: SupportOwners;
  mapResult: (result: {
    displacements: Float64Array;
    von_mises_tets: Float64Array;
    von_mises_tris: Float64Array;
  }) => SolveFields;
  // The stress tensors per original element; apart from mapResult because the
  // stored reference results (web/tests/fixtures/engine-solves) carry no
  // tensors.
  mapStress: (result: {
    stress_tets: Float64Array;
    stress_tris: ElementStress;
  }) => ElementStress;
}

// The pool index of the mid-surface node nearest each node and wall element
// the coupled path moves onto the shell: a node that no solid tet or
// reference point pools (where a support, load or displacement goes), and
// each wall element of the shelled body with its corners (where its stress
// comes from). One call into the Rust locator maps them all.
function coupledShellNodes(
  nodes: Node[],
  elements: Element[],
  model: CoupledModel,
  shells: ShellExtraction,
  wallTets: Set<number>,
): ShellNodeMap {
  const wallElements = elements.filter(
    (element, e) => element.propertyId === shells.shellBody && wallTets.has(e),
  );
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const mapped = new Set<number>();
  nodes.forEach((node, i) => {
    if (!model.refPool.has(i) && !model.solidPool.has(i)) mapped.add(node.id);
  });
  for (const element of wallElements)
    for (const nodeId of element.nodeIds) mapped.add(nodeId);
  const local = mapToShellNodes(
    { vertices: shells.shellVerts, triangles: shells.shellTris },
    nodes.filter((node) => mapped.has(node.id)),
    wallElements,
    nodeById,
  );
  const toPool = (shellNode: number): number => {
    const pool = model.shellPool[shellNode];
    if (pool === undefined)
      throw new Error(`auto-shell: shell node ${shellNode} has no pool node`);
    return pool;
  };
  return {
    ofNode: (nodeId) => toPool(local.ofNode(nodeId)),
    ofElement: (element) => toPool(local.ofElement(element)),
  };
}

// Build the coupled solve of an all-tet multibody model whose Shell body is
// idealised at solve time. Returns null when this path does not apply — a
// single body, no Shell body, or a shell that does not couple to any solid —
// so the caller can try the pure-shell path. Throws when the model cannot be
// idealised (tetShellizeInput) or a body is marked Shell but carries no
// detectable thin wall.
export function prepareAutoCoupledSolve(
  payload: VolumeSolveModel,
  shellBodyIds: Set<number>,
  log: SolveLog,
): AutoCoupledSolve | null {
  const { nodes, elements, materials, properties, constraints } = payload;
  const input = tetShellizeInput(payload, shellBodyIds);
  const { tetElements } = input;
  if (new Set(elements.map((e) => e.propertyId)).size < 2) return null; // need a multibody assembly
  if (shellBodyIds.size === 0) return null; // every body solid → all-solid path

  const vid = buildVertexIndexer(nodes);
  const mesh = buildShellizeMesh(
    nodes,
    tetElements,
    input.surfaceTriangles,
    input.surfaceFaceIds,
    vid,
  );
  const shells = extractShellsOrThrow(mesh, shellBodyIds);

  // The shelled body becomes shells everywhere (shellBodyTets). Distinct
  // solid bodies keep their own nodes and are joined only where the model has a
  // tie connection, by distributing couplings rather than node-merging, so a
  // gapped pin/hole interface is a proper force-and-moment tie instead of a
  // sparse near-hinge.
  const wallTets = shellBodyTets(mesh, shells);
  const couplings = payload.couplings ?? [];
  const refIds = referencePointIds(couplings);
  const model = buildCoupledModel(mesh, shells, wallTets, {
    ties: coupledTies(payload.tieGroups, elements, vid),
    referencePoints: [...refIds].map((nodeId) =>
      vid(nodeId, "coupling reference point"),
    ),
  });
  // Before the bail below: a dropped tie must not be hidden by falling through to
  // the pure-shell path, which would solve a different model entirely.
  logCoupledTieMethods(payload.tieGroups, log);
  reportTieCouplings(model.tieReports, log);
  if (model.coupling.ref.length === 0 && couplings.length === 0) return null; // shell doesn't couple to the solid

  const shellNodes = coupledShellNodes(
    nodes,
    elements,
    model,
    shells,
    wallTets,
  );
  const poolOf = (nodeId: number): number => {
    const vi = vid(nodeId, "coupled bc");
    const rp = model.refPool.get(vi);
    if (rp !== undefined) return rp;
    const sp = model.solidPool.get(vi);
    if (sp !== undefined) return sp;
    return shellNodes.ofNode(nodeId);
  };
  const refPoolIndices = new Set(model.refPool.values());
  const isRefPoint = (pi: number) => refPoolIndices.has(pi);

  const dirichlet = coupledFixedDofs(
    constraints,
    poolOf,
    (pi) => isShellPoolIndex(model, pi),
    isRefPoint,
  );
  // A clamped or DRIVEN shell rim can sit next to the retained base solid; the
  // proximity detector would otherwise couple the very nodes the user
  // constrained (a constrained coupling-dependent node has two constraints on
  // one DOF, which the solve refuses, #377/KOF-210). The BC wins, for a
  // prescribed displacement exactly as for a clamp. The declared
  // surface-to-point couplings ride on the same pool mapping as the BCs: a
  // coupled node whose thin wall was idealised away resolves to the mid-surface
  // node that replaced it, which is where its stiffness now lives.
  const coupling = concatCouplings(
    dropCouplingsOnFixedNodes(model.coupling, [
      ...dirichlet.fixed_dofs,
      ...dirichlet.prescribed_dofs,
    ]),
    buildReferenceCouplings(couplings, (nodeId) => poolOf(nodeId)),
  );
  // Faces wound outward from their tets, so a pressure pushes into the body.
  // Shell nodes and reference points carry rotations, and take a nodal moment.
  // A pressure on a whole face of a curved wall loads the wall's facets.
  const bcsUnder = ({ loads, surfaceLoads }: ModelLoads) => {
    const pressures = curvedWallPressures(
      solidFacesOutward(surfaceLoads, elements, nodes, vid),
      shells,
      { triangles: input.surfaceTriangles, faceIds: input.surfaceFaceIds },
      (nodeId) => vertexOf(mesh, vid(nodeId, "surface load face")),
    );
    refuseEdgeLoadsOnShell(pressures.remaining, (nodeId) =>
      isShellPoolIndex(model, poolOf(nodeId)),
    );
    const nodalLoads = coupledLoads(
      loads,
      pressures.remaining,
      poolOf,
      (pi) => isShellPoolIndex(model, pi) || isRefPoint(pi),
      nodes,
      vid,
      [],
    );
    addShellForces(nodalLoads, pressures.shellForces, (local) => {
      const pool = model.shellPool[local];
      if (pool === undefined)
        throw new Error(`auto-shell: shell node ${local} has no pool node`);
      return pool;
    });
    return engineCoupledBcs(dirichlet, nodalLoads);
  };

  log(
    `[auto-shell] body ${shells.shellBody}: ${shells.walls.length} thin walls → ${model.shellPool.length} shell nodes, ${model.tets.length / 4} solid tets, ${coupling.ref.length} couplings`,
  );
  // buildCoupledModel keeps every tet but the shelled body's wall tets, in
  // order, and every facet is the shelled body's. A body that is entirely
  // shelled contributes no tet, so its material is not part of the solid
  // domain.
  const tetBodies = tetElements
    .filter(
      (el, idx) => !(el.propertyId === shells.shellBody && wallTets.has(idx)),
    )
    .map((el) => el.propertyId);
  const triangleBodies = Array.from(
    { length: model.triangles.length / 3 },
    () => shells.shellBody,
  );
  const { mat, solidAttributes, shellAttributes } = coupledDomainMaterials(
    materials,
    properties,
    {
      bodies: tetBodies,
      describe: (index) => `auto-shell: solid tet ${index}`,
    },
    {
      bodies: triangleBodies,
      describe: (index) => `auto-shell: shell facet ${index}`,
    },
    "auto-shell",
  );

  return {
    mesh: {
      vertices: Float64Array.from(model.pool),
      tets: Int32Array.from(model.tets),
      triangles: Int32Array.from(model.triangles),
      thicknesses: Float64Array.from(model.thicknesses),
      attributes: Int32Array.from(solidAttributes),
      shell_attributes: Int32Array.from(shellAttributes),
    },
    coupling: engineCoupling(coupling),
    bcs: bcsUnder(payload),
    bcsUnder,
    matJson: JSON.stringify(mat),
    // routeSolve refuses any other order on a model with a Shell body.
    elementOrder: SHELL_MODEL_ORDER,
    tetBodies,
    triangleBodies,
    rotationalPool: [...model.shellPool, ...refPoolIndices],
    supports: supportOwners(constraints, model.pool.length / 3, poolOf),
    mapResult: (result) => ({
      displacements: mapCoupledDisplacements(
        result.displacements,
        nodes,
        model,
        shellNodes,
      ),
      vonMises: mapCoupledVonMises(
        result.von_mises_tets,
        result.von_mises_tris,
        elements,
        model,
        shellNodes,
        shells.shellBody,
        wallTets,
      ),
    }),
    mapStress: (result) =>
      mapCoupledStress(
        result.stress_tets,
        result.stress_tris,
        elements,
        model,
        shellNodes,
        shells.shellBody,
        wallTets,
      ),
  };
}

// ── Solve-time pure auto-shell (thin single body / all-shell → shell solve) ──

export interface PureShellSolve {
  mesh: ShellMesh & { thicknesses: Float64Array };
  matJson: string;
  bcsJson: string;
  // The bcsJson of the same model under a load case (KOF-685).
  bcsUnder: (loads: ModelLoads) => string;
  // The idealised body and the essential BCs of bcsJson, for the rigid-body
  // check (lib/solve/rigidBody.ts), which must see the shell that is solved.
  shellBody: number;
  dirichlet: ShellDirichlet;
  // Which support holds each mid-surface DOF, through the same mapping as
  // the BCs.
  supports: SupportOwners;
  mapResult: (result: {
    displacements: Float64Array;
    von_mises: Float64Array;
  }) => SolveFields;
  // The stress tensors per original element, as for AutoCoupledSolve.
  mapStress: (result: { stress: ElementStress }) => ElementStress;
}

// A thin single body (or an assembly where EVERY body is marked Shell) has no
// solid domain to couple to, so prepareAutoCoupledSolve bails. Idealise its
// thin walls to a mid-surface shell mesh and solve it directly with the
// Kirchhoff shell solve — the auto counterpart of the explicit CTRIA3 shell
// path. BCs, loads and results map onto the collapsed mid-surface by nearest
// node, exactly as the coupled path maps the shelled body. Throws when a solid
// body is present (prepareAutoCoupledSolve takes those, so the Shell body
// touches none of them), when the model cannot be idealised, when a body is
// marked Shell but carries no detectable thin wall — so the choice is never
// silently ignored — and when the model has a tie, which the shell solver
// cannot apply.
export function preparePureShellSolve(
  payload: VolumeSolveModel,
  shellBodyIds: Set<number>,
  log: SolveLog,
): PureShellSolve {
  const { nodes, elements, materials, properties, constraints } = payload;
  const input = tetShellizeInput(payload, shellBodyIds);
  const { tetElements } = input;
  // Only when there is NO solid domain to preserve: every body is idealised as a
  // shell. A mixed shell+solid assembly must go through the coupled path — pure
  // shells here would silently drop the solid bodies.
  const solidBodies = [
    ...new Set(
      tetElements
        .map((e) => e.propertyId)
        .filter((body) => !shellBodyIds.has(body)),
    ),
  ];
  if (solidBodies.length > 0)
    throw new Error(
      tr(refusalMessages).shellTouchesNoSolid(
        shellBodiesMarked(shellBodyIds),
        solidBodies.join(", "),
      ),
    );
  // The shell solver applies no tie; refuse it by name rather than drop it.
  const tieRefusal = shellTieRefusal(payload.tieGroups);
  if (tieRefusal !== null) throw new Error(tieRefusal);

  const vid = buildVertexIndexer(nodes);
  const mesh = buildShellizeMesh(
    nodes,
    tetElements,
    input.surfaceTriangles,
    input.surfaceFaceIds,
    vid,
  );
  const shells = extractShellsOrThrow(mesh, shellBodyIds);

  // Single (E, ν) for the whole shell domain — the shelled body's material.
  const prop = properties.find((p) => p.id === shells.shellBody);
  if (!prop)
    throw new Error(`pure shell: no property with id ${shells.shellBody}`);
  const mat = materials.find((mm) => mm.id === prop.materialId);
  if (!mat)
    throw new Error(
      `pure shell: property ${prop.id} references material ${prop.materialId}, which does not exist`,
    );

  // Every node and element of the model is the shell's, so all of them map
  // onto the mid-surface, in one call into the Rust locator.
  const shellNodes = mapToShellNodes(
    { vertices: shells.shellVerts, triangles: shells.shellTris },
    nodes,
    elements,
    new Map(nodes.map((nd) => [nd.id, nd])),
  );

  // Reuse the coupled BC/load mapping (work-equivalent loads, 6·node+dof), then
  // fold it into the shell solver's fixed_vertices/fixed_dofs/point_loads form.
  // Every node here is a shell node and none is a coupling reference point: an
  // all-shell model that declares a coupling is refused by the solve routing,
  // because only the coupled assembler applies one.
  const noReferencePoints: (poolIndex: number) => boolean = () => false;
  const dirichlet = coupledToShellDirichlet(
    coupledFixedDofs(
      constraints,
      shellNodes.ofNode,
      () => true,
      noReferencePoints,
    ),
  );
  // Faces wound outward from their tets, so a pressure pushes into the body.
  // Every node is a shell node, so every node takes a nodal moment.
  // A pressure on a whole face of a curved wall loads the wall's facets.
  const bcsUnder = ({ loads, surfaceLoads }: ModelLoads) => {
    const pressures = curvedWallPressures(
      solidFacesOutward(surfaceLoads, elements, nodes, vid),
      shells,
      { triangles: input.surfaceTriangles, faceIds: input.surfaceFaceIds },
      (nodeId) => vertexOf(mesh, vid(nodeId, "surface load face")),
    );
    refuseEdgeLoadsOnShell(pressures.remaining, () => true);
    const nodalLoads = coupledLoads(
      loads,
      pressures.remaining,
      shellNodes.ofNode,
      () => true,
      nodes,
      vid,
      [],
    );
    addShellForces(nodalLoads, pressures.shellForces, (local) => local);
    return JSON.stringify({
      ...dirichlet,
      point_loads: coupledToShellPointLoads(
        nodalLoads.load_dofs,
        nodalLoads.load_vals,
      ),
    });
  };

  log(
    `[auto-shell] body ${shells.shellBody}: ${shells.walls.length} thin walls → ${shells.shellVerts.length / 3} shell nodes, ${shells.shellTris.length / 3} facets (pure shell, no solid to couple)`,
  );

  return {
    mesh: {
      vertices: Float64Array.from(shells.shellVerts),
      triangles: Int32Array.from(shells.shellTris),
      thicknesses: Float64Array.from(shells.shellThk),
    },
    matJson: JSON.stringify({
      young_modulus: mat.young,
      poisson_ratio: mat.poisson,
    }),
    bcsJson: bcsUnder(payload),
    bcsUnder,
    shellBody: shells.shellBody,
    dirichlet,
    supports: supportOwners(
      constraints,
      shells.shellVerts.length / 3,
      shellNodes.ofNode,
    ),
    mapResult: (result) => {
      // Displacements: every store node takes its nearest mid-surface node's
      // three translations (the mid-surface is offset ~t/2 from the original
      // solid faces).
      const displacements = new Float64Array(3 * nodes.length);
      for (let i = 0; i < nodes.length; i++) {
        const si = shellNodes.ofNode(nodes[i].id);
        displacements[3 * i] = result.displacements[3 * si];
        displacements[3 * i + 1] = result.displacements[3 * si + 1];
        displacements[3 * i + 2] = result.displacements[3 * si + 2];
      }
      // Von Mises per original tet: the worst surface stress of the shell
      // facets adjacent to the tet's nearest mid-surface node (the same
      // recovery the coupled path uses for wall elements).
      const vmByShellNode = maxFacetStressPerNode(
        shells.shellTris,
        result.von_mises,
      );
      const vonMises = new Float64Array(elements.length);
      for (let e = 0; e < elements.length; e++)
        vonMises[e] = shellStressAtCentroid(
          elements[e],
          shellNodes.ofElement(elements[e]),
          vmByShellNode,
          "pure shell stress mapping",
        );
      return { displacements, vonMises };
    },
    mapStress: (result) =>
      mapSurfaces((surface) => {
        const byShellNode = meanFacetTensorPerNode(
          shells.shellTris,
          result.stress[surface],
        );
        return concatTensors(
          elements.map((element) =>
            shellTensorsAtCorners(
              element,
              shellNodes.ofNode,
              byShellNode,
              "pure shell stress mapping",
            ),
          ),
        );
      }),
  };
}

// ── Solve-time dispatch ───────────────────────────────────────────────────────

export type AutoShellSolve =
  | { kind: "coupled"; solve: AutoCoupledSolve }
  | { kind: "pure"; solve: PureShellSolve };

// The solve of an all-tet model with a body marked Shell: coupled to the solid
// bodies it touches, or a pure shell when there is no solid body. Throws with
// the body and the reason when neither applies — a Shell body is never solved
// as solid (KOF-352).
export function prepareAutoShellSolve(
  payload: VolumeSolveModel,
  shellBodyIds: Set<number>,
  log: SolveLog,
): AutoShellSolve {
  const coupled = prepareAutoCoupledSolve(payload, shellBodyIds, log);
  if (coupled) return { kind: "coupled", solve: coupled };
  return {
    kind: "pure",
    solve: preparePureShellSolve(payload, shellBodyIds, log),
  };
}
