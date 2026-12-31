// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-685: an optimization under several load cases, through the functions
// the solver worker calls. Each design domain takes the cases from the
// payload: the full part is measured in its worst case, minimum compliance
// starts from the weighted mean, and a load any case carries reaches the
// checks. The method itself is tested in Rust (topology_load_cases.rs).

import { beforeAll, describe, expect, test } from "bun:test";
import {
  coupledTopologyRun,
  planeTopologyRun,
  shellTopologyRun,
  solidTopologyRun,
} from "../../src/lib/solve/topOptRust.ts";
import {
  coupledTopologyInputs,
  planeTopologyInput,
  shellTopologyInputs,
} from "../../src/lib/solve/topOptCases.ts";
import { keepSolidNodeIds } from "../../src/lib/solve/keepSolid.ts";
import { routeTopOpt } from "../../src/lib/solve/route.ts";
import { beam, plate, shell } from "../support/load-case-models.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const SETTINGS = {
  method: "simp",
  objective: "min_compliance",
  constraints: { volumeFraction: 0.5 },
  filterRadius: "auto",
  maxIterations: 2,
  tolerance: 0.01,
  keepLoadsAndSupportsSolid: false,
  projection: false,
};

function ignore() {
  return undefined;
}

// Each domain: a payload under the given cases (weight and loads), and its
// run, built as the solver worker builds it.
const [solidBeam, coupledBeam, plateShell] = [beam(false), beam(true), shell()];
const threeD = ({ model, push }) => ({
  loads: [push(1, -100), push(2, 180)],
  payload: (cases) => ({
    settings: SETTINGS,
    ...model,
    loads: cases[0].loads,
    ...(cases.length === 1
      ? {}
      : { loadCases: cases.map((c) => ({ ...c, surfaceLoads: [] })) }),
  }),
});
const DOMAINS = {
  solid: {
    ...threeD(solidBeam),
    run: (payload, finish) => solidTopologyRun(fem, payload, ignore, finish),
  },
  "level-set": {
    ...threeD({
      ...solidBeam,
      model: {
        ...solidBeam.model,
        settings: { ...SETTINGS, method: "level_set" },
      },
    }),
    run: (payload, finish) => solidTopologyRun(fem, payload, ignore, finish),
    startsFull: true,
  },
  shell: {
    ...threeD(plateShell),
    run: (payload, finish) =>
      shellTopologyRun(
        fem,
        shellTopologyInputs(payload),
        payload.settings,
        ignore,
        new Uint32Array(0),
        finish,
      ),
  },
  coupled: {
    ...threeD(coupledBeam),
    run: (payload, finish) =>
      coupledTopologyRun(
        fem,
        coupledTopologyInputs(payload, ignore),
        payload.settings,
        ignore,
        new Uint32Array(0),
        finish,
      ),
  },
  plane: {
    loads: [plate(0, [0, -1000]), plate(4, [2500, 0])],
    payload: (cases) => ({
      elements: [],
      settings: SETTINGS,
      plane: cases[0].loads,
      ...(cases.length === 1
        ? {}
        : {
            loadCases: cases.map(({ weight, loads: plane }) => ({
              weight,
              plane,
              loads: [],
              surfaceLoads: [],
            })),
          }),
    }),
    run: (payload, finish) =>
      planeTopologyRun(
        fem,
        planeTopologyInput(payload),
        payload.settings,
        ignore,
        finish,
      ),
  },
};

function measure(run) {
  const full = run.fullCompliance();
  const step = run.step();
  const start = step.compliance;
  step.free();
  return { full, start };
}

describe("an optimization under two load cases", () => {
  for (const [name, domain] of Object.entries(DOMAINS))
    test(`${name}: starts from the weighted mean and measures the worst case`, () => {
      const [first, second] = domain.loads;
      const alone = [first, second].map((loads) =>
        domain.run(domain.payload([{ weight: 1, loads }]), measure),
      );
      const both = domain.run(
        domain.payload([
          { weight: 1, loads: first },
          { weight: 3, loads: second },
        ]),
        measure,
      );
      expect(both.full / Math.max(...alone.map((c) => c.full))).toBeCloseTo(
        1,
        3,
      );
      expect(
        both.start / (0.25 * alone[0].start + 0.75 * alone[1].start),
      ).toBeCloseTo(1, 3);
    });

  test("the nodes kept solid are those of every case", () => {
    const [down, side] = [plateShell.push(2, -1), [{ nodeId: 40, dof: 2 }]];
    const { model } = plateShell;
    const kept = keepSolidNodeIds({
      ...model,
      loads: down,
      loadCases: [
        { weight: 1, loads: down, surfaceLoads: [] },
        { weight: 1, loads: side, surfaceLoads: [] },
      ],
    });
    expect(kept).toContain(40);
    expect(kept).toContain(down[0].nodeId);
  });

  test("a load no path can apply is refused in every case", () => {
    const { push } = solidBeam;
    const model = { ...solidBeam.model, settings: SETTINGS };
    const loads = push(1, -100);
    // A traction on an edge: no face to integrate it over.
    const onEdge = { type: "force", force: [0, 0, 1], faces: [[1, 2]] };
    const refused = (loadCases) => () =>
      routeTopOpt({ ...model, loads, ...loadCases });
    expect(refused({})).not.toThrow();
    expect(refused({ surfaceLoads: [onEdge] })).toThrow();
    expect(
      refused({
        loadCases: [
          { weight: 1, loads, surfaceLoads: [] },
          { weight: 1, loads, surfaceLoads: [onEdge] },
        ],
      }),
    ).toThrow();
  });
});
