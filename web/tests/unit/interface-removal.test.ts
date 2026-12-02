// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Removing and restoring a bonded interface (KOF-541): the store's actions,
// the check that the mesh reflects them, the analysis file round trip (a file
// saved before interfaces could be removed opens with all of them bonded),
// and the body a face pick on an interface face lies on.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import type { BodyInterface } from "../../src/lib/interfaces";

const { useModelStore } = await import("../../src/store/modelStore");
const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile");
const {
  interfaceMeshMismatch,
  restoreInterfaces,
  restoreMeshRemovedInterfaces,
  unconnectedBodies,
} = await import("../../src/lib/interfaces");
const { pickedSolid } = await import("../../src/lib/facePick");
const { studyFingerprint } = await import("../../src/lib/refinementStudy");

// Two bodies sharing CAD face 7; face 3 is body 1's own, face 5 body 2's.
const surface = {
  points: [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ] as [number, number, number][],
  triangles: [
    [0, 1, 2],
    [0, 1, 2],
    [0, 1, 2],
    [0, 1, 2],
  ] as [number, number, number][],
  bodyIds: [1, 1, 2, 2],
  faceIds: [3, 7, 7, 5],
};

const state = () => useModelStore.getState();

beforeEach(() => {
  state().reset();
  state().setStepSurface(surface);
  useModelStore.setState({
    properties: [
      { id: 1, materialId: 1 },
      { id: 2, materialId: 1 },
    ],
  });
});

describe("the store", () => {
  test("removing an interface leaves it listed, removed, and both bodies unbonded", () => {
    state().removeInterface(1);
    expect(state().interfaces).toEqual([
      {
        id: 1,
        bodyA: 1,
        bodyB: 2,
        faceIds: [7],
        type: "bonded",
        removed: true,
      },
    ]);
    expect(unconnectedBodies(state().interfaces, state().properties)).toEqual([
      1, 2,
    ]);
  });

  test("restoring brings back the interface as it was", () => {
    const before = structuredClone(state().interfaces);
    state().removeInterface(1);
    state().restoreInterface(1);
    expect(state().interfaces).toEqual(before);
    expect(unconnectedBodies(state().interfaces, state().properties)).toEqual(
      [],
    );
  });

  test("removing twice, restoring a bonded one or an unknown id is refused", () => {
    expect(() => state().restoreInterface(1)).toThrow("is not removed");
    state().removeInterface(1);
    expect(() => state().removeInterface(1)).toThrow("is removed already");
    expect(() => state().removeInterface(9)).toThrow("does not exist");
  });

  test("the cut between two regions of one body cannot be removed", () => {
    useModelStore.setState({
      properties: [
        { id: 1, materialId: 1 },
        { id: 2, materialId: 1, body: 1 },
      ],
    });
    expect(() => state().removeInterface(1)).toThrow("two regions of one body");
  });

  test("a removal or restore after meshing makes the mesh stale until the next mesh", () => {
    const mismatch = () =>
      interfaceMeshMismatch(
        state().interfaces,
        state().meshRemovedInterfaceIds,
        true,
      );
    expect(mismatch()).toEqual({ removedAfterMesh: [], restoredAfterMesh: [] });
    state().removeInterface(1);
    expect(mismatch().removedAfterMesh.map((i) => i.id)).toEqual([1]);
    useModelStore.setState({ meshRemovedInterfaceIds: [1] });
    expect(mismatch()).toEqual({ removedAfterMesh: [], restoredAfterMesh: [] });
    state().restoreInterface(1);
    expect(mismatch().restoredAfterMesh.map((i) => i.id)).toEqual([1]);
  });
});

describe("a refinement study", () => {
  test("sees a removal or restore as a change to the model it solves", () => {
    const bonded = studyFingerprint(state());
    state().removeInterface(1);
    expect(studyFingerprint(state())).not.toBe(bonded);
    state().restoreInterface(1);
    expect(studyFingerprint(state())).toBe(bonded);
  });
});

describe("the analysis file", () => {
  test("a removed interface and the mesh's open interfaces survive save and open", () => {
    state().removeInterface(1);
    useModelStore.setState({ meshRemovedInterfaceIds: [1] });
    const opened = parseAnalysisFile(serializeAnalysis(state()));
    expect(opened.interfaces).toEqual(state().interfaces);
    expect(opened.meshRemovedInterfaceIds).toEqual([1]);
  });

  test("a bonded model writes exactly what it wrote before", () => {
    const text = serializeAnalysis(state());
    expect(text).not.toContain("removed");
    expect(text).not.toContain("meshRemovedInterfaceIds");
    const opened = parseAnalysisFile(text);
    expect(opened.interfaces?.[0].removed).toBeUndefined();
    expect(opened.meshRemovedInterfaceIds).toEqual([]);
  });

  test("a file saved before removal existed opens with every interface bonded", () => {
    const old = [
      { id: 1, bodyA: 1, bodyB: 2, faceIds: [7], type: "bonded" },
    ] satisfies Omit<BodyInterface, "removed">[];
    expect(restoreInterfaces(surface, old)).toEqual(old);
    expect(restoreMeshRemovedInterfaces(old, undefined)).toEqual([]);
  });

  test("a removed flag other than true, or an unknown open interface, is refused", () => {
    const entry = { id: 1, bodyA: 1, bodyB: 2, faceIds: [7], type: "bonded" };
    expect(() =>
      restoreInterfaces(surface, [{ ...entry, removed: false }]),
    ).toThrow("removed = false");
    expect(() =>
      restoreMeshRemovedInterfaces(restoreInterfaces(surface, [entry]), [4]),
    ).toThrow("interface 4");
  });
});

describe("the body a face pick lies on", () => {
  test("is the one shown body that owns the clicked triangle", () => {
    expect(pickedSolid([1, 2], new Set([2]))).toBe(1);
    expect(pickedSolid([1, 2], new Set([1]))).toBe(2);
    expect(pickedSolid([1, 0], new Set())).toBe(1);
  });

  test("is unknown when both bodies own it and both are shown, or none does", () => {
    expect(pickedSolid([1, 2], new Set())).toBeUndefined();
    expect(pickedSolid([0, 0], new Set())).toBeUndefined();
  });
});
