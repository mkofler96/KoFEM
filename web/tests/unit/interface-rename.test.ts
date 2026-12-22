// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Renaming a body-to-body interface (KOF-627): the store keeps the user's
// name, every place that names the interface uses it, the analysis file
// carries it, and a file without one keeps the body-pair label. A name is a
// label only: the result and the refinement study stand.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile");
const {
  interfaceLabel,
  interfaceMismatchMessage,
  removedAfterMesh,
  restoreInterfaces,
} = await import("../../src/lib/interfaces");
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
const label = () => interfaceLabel(state().interfaces![0], state().properties);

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
  test("an interface is labelled from its bodies until it is renamed", () => {
    expect(label()).toBe("Body 1 ↔ Body 2");
    state().renameInterface(1, "  Weld seam ");
    expect(state().interfaces![0].name).toBe("Weld seam");
    expect(label()).toBe("Weld seam");
  });

  test("a blank name or an unknown interface is refused", () => {
    expect(() => state().renameInterface(1, "   ")).toThrow("blank");
    expect(() => state().renameInterface(9, "Weld")).toThrow("does not exist");
    expect(state().interfaces![0].name).toBeUndefined();
  });

  test("a name changes neither the result nor the refinement study", () => {
    const result = { displacements: new Float64Array(3) };
    useModelStore.setState({ result } as never);
    const before = studyFingerprint(state());
    state().renameInterface(1, "Weld");
    expect(state().result).toBe(result as never);
    expect(studyFingerprint(state())).toBe(before);
  });

  test("the pre-flight line for a stale mesh names the interface by its name", () => {
    state().renameInterface(1, "Weld");
    state().removeInterface(1);
    const stale = removedAfterMesh(state().interfaces, [], true);
    expect(interfaceMismatchMessage(stale, state().properties)).toContain(
      "Weld",
    );
  });
});

describe("the analysis file", () => {
  test("a name survives save and open", () => {
    state().renameInterface(1, "Weld");
    const opened = parseAnalysisFile(serializeAnalysis(state()));
    expect(opened.interfaces).toEqual(state().interfaces);
    expect(opened.interfaces?.[0].name).toBe("Weld");
  });

  test("an unnamed interface is written and opened without a name", () => {
    const opened = parseAnalysisFile(serializeAnalysis(state()));
    expect(opened.interfaces?.[0]).not.toHaveProperty("name");
  });

  test("a file saved before interfaces had names opens with the body-pair label", () => {
    const old = [{ id: 1, bodyA: 1, bodyB: 2, faceIds: [7], type: "bonded" }];
    const restored = restoreInterfaces(surface, old)!;
    expect(restored).toEqual(old as never);
    expect(interfaceLabel(restored[0], state().properties)).toBe(
      "Body 1 ↔ Body 2",
    );
  });

  test("a blank or non-text name is refused, naming what the file holds", () => {
    const saved = (name: unknown) => [
      { id: 1, bodyA: 1, bodyB: 2, faceIds: [7], type: "bonded", name },
    ];
    expect(() => restoreInterfaces(surface, saved("  "))).toThrow(
      'interface 1 has name = "  "; it is non-blank text or absent',
    );
    expect(() => restoreInterfaces(surface, saved(5))).toThrow(
      "interface 1 has name = 5; it is non-blank text or absent",
    );
    expect(() => restoreInterfaces(surface, saved(null))).toThrow(
      "interface 1 has name = null; it is non-blank text or absent",
    );
  });
});
