// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-629: a minimum-volume limit before any run. Choosing minimum volume on
// a model that was never optimized solves the full part once and starts the
// limit at twice its compliance. That value must be the one a finished run
// reports (TopOptRunResult.fullCompliance, PR #801), so the limit does not
// depend on whether the model ran before. Each model is solved both ways
// through the functions the solver worker calls: a minimum-compliance run
// with the Optimize panel's default settings, and the full-part solve with
// the settings the panel sends for it.

import { beforeAll, describe, expect, test } from "bun:test";
import {
  optimizePlaneInRust,
  optimizeShellInRust,
  optimizeSolidInRust,
  planeTopologyRun,
  shellTopologyRun,
  solidTopologyRun,
} from "../../src/lib/solve/topOptRust.ts";
import { buildShellEngineInputs } from "../../src/lib/solve/shell.ts";
import { keepSolidAtVertices } from "../../src/lib/solve/keepSolid.ts";
import {
  DEFAULT_TOPOPT_SETTINGS,
  startingComplianceLimit,
} from "../../src/store/topOptSlice.ts";
import {
  fullPartSettings,
  parseTopOptSettings,
} from "../../src/lib/topOptSettings.ts";
import { beam, plate, shellPlate } from "../support/topopt-models.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

function ignore() {
  return undefined;
}

// The worker's full-part step: measure the built run without a step.
function fullCompliance(run) {
  return run.fullCompliance();
}

// What the panel sends for a new optimization.
function defaultSettings() {
  const { settings, errors } = parseTopOptSettings(DEFAULT_TOPOPT_SETTINGS);
  if (settings === null) throw new Error(JSON.stringify(errors));
  return settings;
}

// Both values, and the limits the panel would fill from each. The same
// solve on the same model: equal to the last bit.
function expectSameStart(measured, finished) {
  expect(measured).toBeGreaterThan(0);
  expect(measured).toBe(finished);
  expect(startingComplianceLimit(measured)).toBe(
    startingComplianceLimit(finished),
  );
}

describe("the full part's compliance before any run", () => {
  test("a solid beam gives the value a finished run reports", () => {
    const model = beam(12, 2, 2);
    const finished = optimizeSolidInRust(
      fem,
      { ...model, settings: defaultSettings() },
      ignore,
      ignore,
    );
    const measured = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(undefined) },
      ignore,
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
  });

  test("a solid beam with a region kept empty gives the value a finished run reports", () => {
    const model = beam(12, 2, 2);
    // The middle cells of the beam: a hole the design keeps.
    const passive = { void: [36, 37, 38, 39, 40, 41] };
    const finished = optimizeSolidInRust(
      fem,
      { ...model, settings: { ...defaultSettings(), passive } },
      ignore,
      ignore,
    );
    const measured = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(passive) },
      ignore,
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
    const whole = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(undefined) },
      ignore,
      fullCompliance,
    );
    expect(measured).toBeGreaterThan(whole);
  });

  test("a 2D plate gives the value a finished run reports", () => {
    const input = plate();
    const finished = optimizePlaneInRust(
      fem,
      input,
      defaultSettings(),
      ignore,
      ignore,
    );
    const measured = planeTopologyRun(
      fem,
      input,
      fullPartSettings(undefined),
      ignore,
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
  });

  test("a shell plate gives the value a finished run reports", () => {
    const plate = shellPlate(8);
    const inputs = buildShellEngineInputs(plate);
    // The plate's point loads sit on every node its supports leave free, so
    // keeping loads and supports solid would leave nothing to design.
    const finished = optimizeShellInRust(
      fem,
      inputs,
      { ...defaultSettings(), keepLoadsAndSupportsSolid: false },
      ignore,
      ignore,
      keepSolidAtVertices(plate),
    );
    const measured = shellTopologyRun(
      fem,
      inputs,
      fullPartSettings(undefined),
      ignore,
      keepSolidAtVertices(plate),
      fullCompliance,
    );
    expectSameStart(measured, finished.fullCompliance);
  });

  test("a minimum-volume run starts from the same full part", () => {
    const model = beam(12, 2, 2);
    const measured = solidTopologyRun(
      fem,
      { ...model, settings: fullPartSettings(undefined) },
      ignore,
      fullCompliance,
    );
    const finished = optimizeSolidInRust(
      fem,
      {
        ...model,
        settings: {
          ...defaultSettings(),
          objective: "min_volume",
          constraints: {
            complianceLimit: Number(startingComplianceLimit(measured)),
          },
          maxIterations: 5,
        },
      },
      ignore,
      ignore,
    );
    expectSameStart(measured, finished.fullCompliance);
  });
});
