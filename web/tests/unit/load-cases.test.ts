// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Load cases in the model (KOF-685). A model has one, unnamed, until a second
// is added; then every load acts in the cases it names, and the arrays the
// solver reads, the viewport's loads and the result are the shown case's.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { loadCaseModels } = await import("../../src/lib/loadCaseModels");
const { drawnLoads, loadCaseDependents, loadsInCase } =
  await import("../../src/lib/loadCases");

const model = () => useModelStore.getState();
const face = (...nodeIds: number[]) => ({
  label: "Point",
  nodeIds,
  geometry: "point" as const,
});
const push = (node: number, force: [number, number, number]) =>
  model().createLoadGroup([face(node)], 0, 0, "force", force);
const applied = () =>
  model().loads.map(({ nodeId, dof, value }) => [nodeId, dof, value]);
const names = () => model().loadCases.map((c) => c.name);
const casesOf = () => model().loadGroups.map((g) => g.loadCaseIds);
const field = (value: number) => ({
  displacements: new Float64Array(12).fill(value),
});

beforeEach(() => {
  model().reset();
  useModelStore.setState({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 0, y: 1, z: 0 },
      { id: 4, x: 0, y: 0, z: 1 },
    ],
    elements: [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
  });
});

describe("a model with one load case", () => {
  test("names none, and its loads say nothing about cases", () => {
    push(1, [0, 0, -10]);
    expect(model().loadCases).toEqual([]);
    expect(model().activeLoadCaseId).toBeNull();
    expect(casesOf()).toEqual([undefined]);
    expect(applied()).toEqual([[1, 2, -10]]);
    expect(loadCaseModels(model())).toEqual([
      { loadCase: null, model: model() },
    ]);
  });
});

describe("a second load case", () => {
  beforeEach(() => {
    push(1, [0, 0, -10]);
    model().addLoadCase();
  });

  test("starts empty and shown; the loads there were stay in the first", () => {
    expect(names()).toEqual(["Load case 1", "Load case 2"]);
    expect(model().loadCases.map((c) => c.weight)).toEqual([1, 1]);
    expect(model().activeLoadCaseId).toBe(2);
    expect(casesOf()).toEqual([[1]]);
    expect(applied()).toEqual([]);
  });

  test("takes the loads made while it is shown", () => {
    push(2, [5, 0, 0]);
    expect(casesOf()).toEqual([[1], [2]]);
    expect(applied()).toEqual([[2, 0, 5]]);
    model().selectLoadCase(1);
    expect(applied()).toEqual([[1, 2, -10]]);
    expect(loadsInCase(model().loadGroups, 1).map((g) => g.id)).toEqual([1]);
  });

  test("shares a load with the first, which always acts in one", () => {
    model().setLoadInCase(1, 2, true);
    expect(casesOf()).toEqual([[1, 2]]);
    expect(applied()).toEqual([[1, 2, -10]]);
    model().setLoadInCase(1, 1, false);
    expect(casesOf()).toEqual([[2]]);
    expect(() => model().setLoadInCase(1, 2, false)).toThrow(/at least one/);
  });

  test("gives the solver a model for each case", () => {
    push(2, [5, 0, 0]);
    const models = loadCaseModels(model());
    expect(models.map((m) => m.loadCase?.name)).toEqual(names());
    expect(models.map((m) => m.model.loads.map((l) => l.nodeId))).toEqual([
      [1],
      [2],
    ]);
    expect(models.map((m) => m.model.loadGroups.length)).toEqual([1, 1]);
    // The shown case's arrays are the store's own.
    expect(models[1].model.loads).toBe(model().loads);
  });

  test("goes with its own loads, and leaves the shared ones", () => {
    push(2, [5, 0, 0]);
    push(3, [0, 7, 0]);
    model().setLoadInCase(3, 1, true);
    expect(loadCaseDependents(model().loadGroups, 2)).toEqual(["Load 2"]);
    model().deleteLoadCase(2);
    // One case is left: the model is back to an unnamed one.
    expect(model().loadCases).toEqual([]);
    expect(model().activeLoadCaseId).toBeNull();
    expect(model().loadGroups.map((g) => g.id)).toEqual([1, 3]);
    expect(casesOf()).toEqual([undefined, undefined]);
    expect(applied()).toEqual([
      [1, 2, -10],
      [3, 1, 7],
    ]);
  });

  test("is not given a number twice", () => {
    model().addLoadCase();
    model().deleteLoadCase(3);
    model().addLoadCase();
    expect(model().loadCases.map((c) => c.id)).toEqual([1, 2, 4]);
  });

  test("keeps its name and weight, and refuses bad ones", () => {
    model().renameLoadCase(2, " Braking ");
    model().setLoadCaseWeight(2, 3);
    expect(model().loadCases[1]).toEqual({ id: 2, name: "Braking", weight: 3 });
    expect(() => model().renameLoadCase(2, " ")).toThrow();
    for (const weight of [0, -1, Number.NaN, Infinity])
      expect(() => model().setLoadCaseWeight(2, weight)).toThrow(/weight/);
  });
});

describe("the results of the load cases", () => {
  const results = [field(1), field(2)];
  beforeEach(() => {
    push(1, [0, 0, -10]);
    model().addLoadCase();
    push(2, [5, 0, 0]);
    model().setLoadCaseResults([
      { loadCaseId: 1, result: results[0] },
      { loadCaseId: 2, result: results[1] },
    ]);
    useModelStore.setState({
      densityResult: {
        density: new Float64Array([1]),
        history: [],
        outcome: "converged" as const,
        iterations: 1,
      },
    });
  });

  test("the shown case's is the result", () => {
    expect(model().result?.displacements[0]).toBe(2);
    model().selectLoadCase(1);
    expect(model().result?.displacements[0]).toBe(1);
    model().selectLoadCase(2);
    expect(model().result?.displacements[0]).toBe(2);
    expect(model().densityResult).not.toBeNull();
  });

  test("a changed load clears every case's", () => {
    model().updateLoadGroup(1, "force", 0, [0, 0, -20]);
    model().selectLoadCase(1);
    expect(model().result).toBeNull();
    expect(model().loadCaseResults).toEqual([]);
  });

  test("a weight clears the design alone, a name nothing", () => {
    model().renameLoadCase(1, "Own weight");
    expect(model().densityResult).not.toBeNull();
    model().setLoadCaseWeight(1, 2);
    expect(model().densityResult).toBeNull();
    expect(model().result).not.toBeNull();
  });

  test("a load moved between cases clears all of them", () => {
    model().setLoadInCase(1, 2, true);
    expect(model().result).toBeNull();
    expect(model().densityResult).toBeNull();
  });

  test("they must cover the model's cases", () => {
    expect(() =>
      model().setLoadCaseResults([{ loadCaseId: 1, result: results[0] }]),
    ).toThrow(/every load case/);
  });
});

test("a new model has one case again", () => {
  push(1, [0, 0, -10]);
  model().addLoadCase();
  model().reset();
  expect(model().loadCases).toEqual([]);
  expect(model().activeLoadCaseId).toBeNull();
  expect(model().loadCaseResults).toEqual([]);
});

describe("the loads the view draws", () => {
  const drawn = () => drawnLoads(model()).map((g) => g.id);
  const open = (group: "boundary" | "studies", kind: "load" | "loadCase") =>
    model().selectTreeNode({ group, target: { type: "item", kind, id: 1 } });

  test("are all of them, and an open load case's only", () => {
    push(1, [0, 0, -10]);
    model().addLoadCase();
    push(2, [5, 0, 0]);
    const [first, second] = model().loadGroups.map((g) => g.id);
    expect(drawn()).toEqual([second]);
    open("boundary", "load");
    expect(drawn()).toEqual([first, second]);
    open("studies", "loadCase");
    expect(drawn()).toEqual([first]);
  });

  test("are the shown case's in Results", () => {
    push(1, [0, 0, -10]);
    model().addLoadCase();
    push(2, [5, 0, 0]);
    model().selectTreeNode({
      group: "results",
      target: { type: "add", kind: null },
    });
    expect(drawn()).toEqual([model().loadGroups[1].id]);
  });
});

describe("a load case and a study of the same number", () => {
  test("are told apart: the case does not open the optimization's view", () => {
    model().addStudy("static");
    model().addStudy("topopt", 1);
    model().addLoadCase();
    expect(model().studies[1]).toMatchObject({ id: 2, kind: "topopt" });
    model().selectTreeNode({
      group: "studies",
      target: { type: "item", kind: "loadCase", id: 2 },
    });
    expect(model().mode).toBe("solve");
  });
});
