// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The load cases of an optimization (KOF-685): what the design carries, one
// at a time, on the same supports. A payload without `loadCases` has one, the
// loads it holds itself. Each design domain reads a case through the inputs
// its static solve reads, so the model is built once, from the first case,
// and the others add their loads.

import type {
  TopOptLoadCase,
  TopOptPayload,
} from "../../workers/solverTypes.js";
import {
  buildCoupledEngineInputs,
  type CoupledEngineInputs,
  type EngineCoupledBcs,
} from "./coupled.js";
import type { ShellMesh } from "./contracts.js";
import type { PlaneSolveInput } from "./planeRust.js";
import { buildShellEngineInputs } from "./shell.js";

// The cases, at least one.
export function topOptLoadCases(
  payload: Pick<
    TopOptPayload,
    "loads" | "surfaceLoads" | "plane" | "loadCases"
  >,
): [TopOptLoadCase, ...TopOptLoadCase[]] {
  const { loads, surfaceLoads = [], plane, loadCases } = payload;
  if (loadCases === undefined)
    return [{ weight: 1, loads, surfaceLoads, plane }];
  const [first, ...rest] = loadCases;
  if (first === undefined)
    throw new Error("an optimization needs at least one load case");
  return [first, ...rest];
}

// The payload with one case's loads as its own.
const underCase = (
  payload: TopOptPayload,
  { loads, surfaceLoads, plane }: TopOptLoadCase,
): TopOptPayload => ({
  ...payload,
  loads,
  surfaceLoads,
  plane,
  loadCases: undefined,
});

export interface ShellTopologyInputs {
  mesh: ShellMesh;
  matJson: string;
  bcsJson: string;
  // Every case; absent for the one of `bcsJson`.
  loadCases?: { weight: number; bcsJson: string }[];
}

export function shellTopologyInputs(
  payload: TopOptPayload,
): ShellTopologyInputs {
  const [first, ...rest] = topOptLoadCases(payload);
  const inputs = buildShellEngineInputs(underCase(payload, first));
  const bcsOf = (loadCase: TopOptLoadCase) => ({
    weight: loadCase.weight,
    bcsJson: buildShellEngineInputs(underCase(payload, loadCase)).bcsJson,
  });
  return {
    ...inputs,
    loadCases: [
      { weight: first.weight, bcsJson: inputs.bcsJson },
      ...rest.map(bcsOf),
    ],
  };
}

// Every case; absent for the one of `bcs`.
export interface CoupledLoadCases {
  loadCases?: { weight: number; bcs: EngineCoupledBcs }[];
}

export function coupledTopologyInputs(
  payload: TopOptPayload,
  log: (line: string) => void,
): CoupledEngineInputs & CoupledLoadCases {
  const [first, ...rest] = topOptLoadCases(payload);
  const inputs = buildCoupledEngineInputs(underCase(payload, first), log);
  const bcsOf = (loadCase: TopOptLoadCase) => ({
    weight: loadCase.weight,
    // The same model again: its log lines would only repeat the first's.
    bcs: buildCoupledEngineInputs(underCase(payload, loadCase), () => {}).bcs,
  });
  return {
    ...inputs,
    loadCases: [{ weight: first.weight, bcs: inputs.bcs }, ...rest.map(bcsOf)],
  };
}

export type PlaneTopologyInput = PlaneSolveInput & {
  // Every case; absent for the one of the input itself.
  loadCases?: ({ weight: number } & Pick<
    PlaneSolveInput,
    "edgeGroups" | "loads"
  >)[];
};

export function planeTopologyInput(payload: TopOptPayload): PlaneTopologyInput {
  const cases = topOptLoadCases(payload).map(({ weight, plane }) => {
    if (plane === undefined)
      throw new Error(
        "routeTopOpt: the 2D model's plane input is missing; build it with planeSolveInput",
      );
    return { weight, plane };
  });
  return {
    ...cases[0].plane,
    loadCases: cases.map(({ weight, plane: { edgeGroups, loads } }) => ({
      weight,
      edgeGroups,
      loads,
    })),
  };
}
