// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where a topology optimization keeps its elements solid (KOF-644): at the
// supports and where a load is introduced into the part. On a solid or a 2D
// part every load acts on its boundary, so the Rust run reads those nodes off
// its assembled forces. On a shell a pressure, or a force spread over facets,
// acts on the design itself: the assembled forces cannot tell it from an
// edge or point load, so shell and coupled runs get their nodes from here.
// TypeScript, because it reads the app's load and coupling records, which
// reach the Rust module only as assembled forces.

import type {
  Constraint,
  Load,
  Node,
  SurfaceLoad,
} from "../../workers/solverTypes.js";
import { coupledNodeIds, type CouplingDefinition } from "../coupling.js";
import { faceKey } from "../../store/boundaryRebuild.js";
import { buildVertexIndexer } from "../solveMeshPacking.js";

export interface KeepSolidModel {
  elements: readonly { type: string; nodeIds: readonly number[] }[];
  constraints: readonly Pick<Constraint, "nodeId">[];
  loads: readonly Pick<Load, "nodeId">[];
  surfaceLoads?: readonly Pick<SurfaceLoad, "faces">[];
  couplings?: readonly CouplingDefinition[];
  // Every load case of a model with several, in place of the loads above.
  loadCases?: readonly Pick<KeepSolidModel, "loads" | "surfaceLoads">[];
}

// The store node ids, ascending, of the supports and of every load, of
// any load case, that does not act on shell facets. A support or load on a coupling's reference
// point counts at the surface the coupling grips.
export function keepSolidNodeIds(model: KeepSolidModel): number[] {
  const gripped = new Map(
    (model.couplings ?? []).map((coupling) => [
      coupling.refNodeId,
      coupledNodeIds(coupling),
    ]),
  );
  const facets = new Set(
    model.elements
      .filter((element) => element.type === "CTRIA3")
      .map((element) => faceKey([...element.nodeIds])),
  );
  const kept = new Set<number>();
  const keep = (nodeId: number) => {
    const surface = gripped.get(nodeId);
    if (surface === undefined) kept.add(nodeId);
    else for (const id of surface) kept.add(id);
  };
  for (const { nodeId } of model.constraints) keep(nodeId);
  const keepLoaded = ({
    loads,
    surfaceLoads = [],
  }: Pick<KeepSolidModel, "loads" | "surfaceLoads">) => {
    for (const { nodeId } of loads) keep(nodeId);
    for (const face of surfaceLoads.flatMap(({ faces }) => faces))
      if (!facets.has(faceKey(face))) for (const id of face) keep(id);
  };
  if (model.loadCases === undefined) keepLoaded(model);
  else model.loadCases.forEach(keepLoaded);
  return [...kept].sort((a, b) => a - b);
}

// keepSolidNodeIds as the shell model's vertices, the order of the payload's
// nodes (buildShellEngineInputs).
export function keepSolidAtVertices(
  model: KeepSolidModel & { nodes: Node[] },
): Uint32Array {
  const vid = buildVertexIndexer(model.nodes);
  return Uint32Array.from(keepSolidNodeIds(model), (nodeId) =>
    vid(nodeId, "the elements kept solid"),
  );
}

// keepSolidNodeIds as the coupled model's pool nodes
// (buildCoupledEngineInputs).
export function keepSolidAtPool(
  model: KeepSolidModel & { nodes: Node[] },
  poolOfVertex: ReadonlyMap<number, number>,
): Uint32Array {
  const vid = buildVertexIndexer(model.nodes);
  return Uint32Array.from(keepSolidNodeIds(model), (nodeId) => {
    const pool = poolOfVertex.get(vid(nodeId, "the elements kept solid"));
    if (pool === undefined)
      throw new Error(
        `the elements kept solid: node ${nodeId} is not part of the solved model — the model is inconsistent`,
      );
    return pool;
  });
}
