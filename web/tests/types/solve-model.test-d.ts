// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The solve model is one of two kinds (KOF-533): a 2D model carries its plane
// and no 3D mesh or BC arrays, a 3D model no plane. These lines are checked by
// tsc (bun run typecheck), not run: each @ts-expect-error fails the check if
// the line it marks compiles.

import type {
  PlaneSolveModel,
  SolveModel,
  VolumeSolveModel,
} from "../../src/workers/solverTypes";
import type { PlaneSolveInput } from "../../src/lib/solve/planeRust";

declare const plane: PlaneSolveInput;
declare const planeModel: PlaneSolveModel;
declare const volumeModel: VolumeSolveModel;
declare const model: SolveModel;

// @ts-expect-error a 2D model has no 3D nodes
export const planeNodes = planeModel.nodes;
// @ts-expect-error nor 3D supports
export const planeConstraints = planeModel.constraints;
// @ts-expect-error a 3D model has no plane
export const volumePlane = volumeModel.plane;

export const bothKinds: PlaneSolveModel = {
  kind: "plane",
  plane,
  materials: [],
  properties: [],
  // @ts-expect-error a 2D model cannot also carry a 3D mesh
  nodes: [],
};

export const planeOfVolume: VolumeSolveModel = {
  kind: "volume",
  nodes: [],
  elements: [],
  materials: [],
  properties: [],
  constraints: [],
  loads: [],
  // @ts-expect-error a 3D model cannot also carry a plane
  plane,
};

// @ts-expect-error a model of either kind has no nodes until narrowed
export const unnarrowed = model.nodes;

// Narrowed on its kind, each model has what its solve reads.
export function meshOf(solved: SolveModel): number {
  return solved.kind === "plane"
    ? solved.plane.mesh.vertices.length / 3
    : solved.nodes.length;
}
