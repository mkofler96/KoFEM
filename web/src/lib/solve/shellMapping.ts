// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Between a Shell body's solid and the mid-surface it is solved on, for the
// auto-shell paths (coupled and pure shell). The mapping runs in Rust
// (crates/kofem-shellize/src/result_map.rs, KOF-637); this file hands it the
// app's arrays. The Rust module must be loaded first (loadFemModule).

import { ShellResultMap } from "../../wasm/fem/kofem_wasm.js";
import type { ShellExtraction, ShellizeMesh } from "../shellize.js";
import { mapSurfaces, type ElementStress } from "../stressFields.js";

// The model solved in place of the solid.
export interface SolvedModel {
  vertices: ArrayLike<number>; // x, y, z per node
  // Solid vertex → solved node, for the vertices solved as themselves (the
  // solid bodies' and the reference points). A later entry wins.
  kept: [number, number][];
  shellNodes: ArrayLike<number>; // solved node per mid-surface node
}

// The map from the solved model back to `mesh`, whose tets `wallTets` the
// facets of `shells` replaced. It holds memory in the Rust module: the solve
// that owns it frees it (AutoCoupledSolve, PureShellSolve `release`).
export function shellResultMap(
  mesh: ShellizeMesh,
  shells: ShellExtraction,
  wallTets: Iterable<number>,
  solved: SolvedModel,
): ShellResultMap {
  return new ShellResultMap(
    Float64Array.from(mesh.V),
    Uint32Array.from(mesh.tet),
    Uint32Array.from(wallTets),
    Float64Array.from(solved.vertices),
    Uint32Array.from(solved.kept, ([vertex]) => vertex),
    Uint32Array.from(solved.kept, ([, node]) => node),
    Uint32Array.from(solved.shellNodes),
    Uint32Array.from(shells.shellTris),
  );
}

// The corner stress tensors per element of the solid on each surface:
// `solidTensors` of the tets kept as solid, `facetTensors` of the facets.
export const mapStressToSolid = (
  map: ShellResultMap,
  solidTensors: Float64Array,
  facetTensors: ElementStress,
): ElementStress =>
  mapSurfaces((surface) =>
    map.cornerTensors(solidTensors, facetTensors[surface]),
  );
