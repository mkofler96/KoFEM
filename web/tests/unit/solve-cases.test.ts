// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-685: the static solve sends every load case in one request, so the
// worker sets the model up once. It says which case is solved, names the case
// that fails, and gives each case its own result.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import "../support/browser-globals.mjs";
import { FakeWorker, liveWorker, request } from "../support/fake-worker.ts";
import { LoadCaseError, WorkerResetError } from "../../src/lib/workerError.ts";

const { useModelStore } = await import("../../src/store/modelStore");
const { caseModels, payloadCases, routedCases, solveCases } =
  await import("../../src/lib/solve/staticCases");
const { resetWorker } = await import("../../src/workers/sharedWorker");

const model = () => useModelStore.getState();
const face = (nodeId: number) => ({
  label: "Point",
  nodeIds: [nodeId],
  geometry: "point" as const,
});
const push = (node: number, force: [number, number, number]) =>
  model().createLoadGroup([face(node)], 0, 0, "force", force);
const fields = (value: number) => ({
  displacements: new Float64Array(12).fill(value),
  vonMises: new Float64Array(1).fill(value),
});

const scope = globalThis as { Worker?: unknown };
const previousWorker = scope.Worker;
beforeAll(() => {
  scope.Worker = FakeWorker;
});
afterAll(() => {
  scope.Worker = previousWorker;
});

beforeEach(() => {
  resetWorker();
  model().reset();
  useModelStore.setState({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 0, y: 1, z: 0 },
      { id: 4, x: 0, y: 0, z: 1 },
    ],
    elements: [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
    // Quadratic elements have no thin-wall check to answer.
    elementOrder: 2,
  });
  push(1, [0, 0, -10]);
});

function start(wanted = () => true) {
  const said: string[] = [];
  const solved = solveCases(
    payloadCases(routedCases(caseModels(model()))),
    wanted,
    (line) => said.push(line),
  );
  return { said, solved, sent: request("solve") };
}

const loads = (sent: { payload?: unknown }) => {
  const { loads: own, loadCases } = sent.payload as {
    loads: { value: number }[];
    loadCases?: { loads: { value: number }[] }[];
  };
  const values = (each: { value: number }[]) => each.map(({ value }) => value);
  return {
    own: values(own),
    cases: loadCases?.map((each) => values(each.loads)),
  };
};

test("a model with one case is sent and answered as itself", async () => {
  const { said, solved, sent } = start();
  expect(loads(sent)).toEqual({ own: [-10], cases: undefined });
  liveWorker().reply({ id: sent.id, ok: true, ...fields(1) });
  const [{ loadCase, result }] = await solved;
  expect(loadCase).toBeNull();
  expect(result.displacements[0]).toBe(1);
  expect(said).toEqual([]);
});

describe("two load cases", () => {
  beforeEach(() => {
    model().addLoadCase();
    push(2, [5, 0, 0]);
  });

  test("go in one request, and each gets its result", async () => {
    const { said, solved, sent } = start();
    expect(loads(sent)).toEqual({ own: [-10], cases: [[-10], [5]] });
    const { id } = sent;
    liveWorker().reply({ id, loadCase: 0 });
    liveWorker().reply({ id, loadCase: 1 });
    liveWorker().reply({ id, ok: true, cases: [fields(1), fields(2)] });
    const names = model().loadCases.map(({ name }) => name);
    const results = await solved;
    expect(results.map(({ loadCase }) => loadCase?.name)).toEqual(names);
    expect(results.map(({ result }) => result.displacements[0])).toEqual([
      1, 2,
    ]);
    expect(said).toEqual([
      `Load case 1 of 2: ${names[0]}`,
      `Load case 2 of 2: ${names[1]}`,
    ]);
    const sentSolves = liveWorker().posted.filter((m) => m.type === "solve");
    expect(sentSolves).toHaveLength(1);
  });

  test("the one that fails is named", async () => {
    const { solved, sent } = start();
    liveWorker().reply({
      id: sent.id,
      ok: false,
      stage: "solving",
      loadCase: 1,
      error: "CG breakdown",
    });
    const err = await solved.catch((failure: unknown) => failure);
    expect(err).toBeInstanceOf(LoadCaseError);
    expect((err as Error).message).toBe(
      `${model().loadCases[1].name}: CG breakdown`,
    );
  });

  test("a failure of the model they share names none", async () => {
    const { solved, sent } = start();
    liveWorker().reply({
      id: sent.id,
      ok: false,
      stage: "solving",
      error: "not fully constrained",
    });
    const err = await solved.catch((failure: unknown) => failure);
    expect(err).not.toBeInstanceOf(LoadCaseError);
    expect((err as Error).message).toBe("not fully constrained");
  });

  test("results that do not cover them are refused", async () => {
    const { solved, sent } = start();
    liveWorker().reply({ id: sent.id, ok: true, cases: [fields(1)] });
    await expect(solved).rejects.toThrow("1 results for 2 load cases");
  });

  test("a run nobody wants any more ends", async () => {
    const { solved, sent } = start(() => false);
    liveWorker().reply({
      id: sent.id,
      ok: true,
      cases: [fields(1), fields(2)],
    });
    await expect(solved).rejects.toBeInstanceOf(WorkerResetError);
  });
});
