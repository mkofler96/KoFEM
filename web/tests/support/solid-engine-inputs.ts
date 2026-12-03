// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The all-solid (CTETRA/CHEXA) inputs of the removed C++ solid solve and solid
// topology optimizer (solve_linear_elastic, optimize_topology). The Rust-vs-C++
// tests build them from a store model to look up the stored C++ result
// (support/engine-solves.mjs hashes them), so this packing must stay as it was
// when the fixtures were recorded.

import type {
  Constraint,
  Element,
  Load,
  Material,
  Node,
  Property,
  SurfaceLoad,
} from "../../src/workers/solverTypes.ts";
import type { SolveMesh } from "../../src/lib/solve/contracts.ts";
import {
  packSolveMesh,
  resolveMaterials,
  groupDirichlet,
  groupPointLoads,
  type VertexIndexer,
} from "../../src/lib/solveMeshPacking.ts";
import { surfaceLoadsToVertices } from "../../src/lib/solve/bcs.ts";

export interface SolidEngineInputs {
  mesh: SolveMesh;
  matJson: string;
  bcsJson: string;
  // Design elements in the order they cross the WASM boundary: tets, then hexes.
  elementCount: number;
}

// The solid model the solid engine entries take. `vid` indexes element
// connectivity; `refVid` resolves every stored node reference (constraints,
// loads, surface-load faces), which a tie remaps to its representative first.
export function buildSolidEngineInputs(
  model: {
    nodes: Node[];
    elements: Element[];
    materials: Material[];
    properties: Property[];
    constraints: Constraint[];
    loads: Load[];
    surfaceLoads?: SurfaceLoad[];
  },
  vid: VertexIndexer,
  refVid: VertexIndexer = vid,
): SolidEngineInputs {
  // Tets and hexs cross the WASM boundary as separate arrays (tets first) —
  // the per-element material attributes must follow the same order.
  const tetElements = model.elements.filter((e) => e.type === "CTETRA");
  const hexElements = model.elements.filter((e) => e.type === "CHEXA");
  const mesh = packSolveMesh(model.nodes, tetElements, hexElements, vid);
  const { materials: engineMaterials, attributes } = resolveMaterials(
    [...tetElements, ...hexElements],
    model.materials,
    model.properties,
  );
  mesh.attributes = attributes;

  const bcs = {
    ...groupDirichlet(model.constraints, refVid),
    point_loads: groupPointLoads(model.loads, refVid),
    surface_loads: surfaceLoadsToVertices(model.surfaceLoads, refVid),
  };
  return {
    mesh,
    matJson: JSON.stringify(engineMaterials),
    bcsJson: JSON.stringify(bcs),
    elementCount: tetElements.length + hexElements.length,
  };
}
