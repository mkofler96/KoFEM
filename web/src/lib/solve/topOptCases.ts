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
  buildCoupledEngineModel,
  type CoupledEngineInputs,
} from "./coupled.js";
import type { ShellMesh } from "./contracts.js";
import type { MixedLoads } from "./coupledRust.js";
import type { PlaneSolveInput } from "./planeRust.js";
import { buildShellEngineModel } from "./shell.js";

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
  const cases = topOptLoadCases(payload);
  const { inputs, bcsUnder } = buildShellEngineModel(
    underCase(payload, cases[0]),
  );
  return {
    ...inputs,
    loadCases: cases.map((loadCase) => ({
      weight: loadCase.weight,
      bcsJson: bcsUnder(loadCase),
    })),
  };
}

// Every case; absent for the one of the inputs themselves.
export interface CoupledLoadCases {
  loadCases?: { weight: number; loads: MixedLoads }[];
}

export function coupledTopologyInputs(
  payload: TopOptPayload,
  log: (line: string) => void,
): CoupledEngineInputs & CoupledLoadCases {
  const cases = topOptLoadCases(payload);
  const { inputs, loadsUnder } = buildCoupledEngineModel(
    underCase(payload, cases[0]),
    log,
  );
  return {
    ...inputs,
    loadCases: cases.map((loadCase) => ({
      weight: loadCase.weight,
      loads: loadsUnder(loadCase),
    })),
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
