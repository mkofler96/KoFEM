// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-573: every model tree row carries its hide and delete buttons in the
// same place. Which rows get which: an eye on what the view draws and the user
// may hide (bodies and regions, supports, loads, ties, contacts, couplings),
// a cross on everything the user made. A body is hidden, never deleted, from
// the tree; a material has no eye and can be deleted only while no body uses
// it and another material remains, the same rule as the Materials panel.

import { beforeEach, describe, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { canDeleteMaterial } = await import("../../src/store/materialSlice");
const { ROW_ACTIONS } = await import("../../src/store/treeRowActions");

describe("ROW_ACTIONS", () => {
  const expected = {
    body: { eye: true, cross: false },
    region: { eye: true, cross: false },
    material: { eye: false, cross: true },
    mesh: { eye: false, cross: false },
    faceRefinement: { eye: false, cross: true },
    bodyRefinement: { eye: false, cross: true },
    bc: { eye: true, cross: true },
    loadCase: { eye: false, cross: true },
    load: { eye: true, cross: true },
    tie: { eye: true, cross: true },
    contact: { eye: true, cross: true },
    generalContact: { eye: false, cross: true },
    coupling: { eye: true, cross: true },
    temperature: { eye: false, cross: true },
    acceleration: { eye: false, cross: true },
    interface: { eye: false, cross: true },
    study: { eye: false, cross: true },
    plot: { eye: false, cross: true },
    section: { eye: false, cross: true },
    reactions: { eye: false, cross: true },
  };
  for (const [kind, actions] of Object.entries(expected)) {
    test(`a ${kind} row: eye ${actions.eye}, cross ${actions.cross}`, () => {
      expect(ROW_ACTIONS[kind as keyof typeof ROW_ACTIONS]).toEqual(actions);
    });
  }

  test("covers every tree row kind", () => {
    expect(Object.keys(ROW_ACTIONS).sort()).toEqual(
      Object.keys(expected).sort(),
    );
  });
});

const ALUMINIUM = {
  name: "Aluminium",
  young: 70000,
  poisson: 0.33,
  density: 2.7e-9,
  law: "linearElastic" as const,
};

describe("deleting a material", () => {
  const state = () => useModelStore.getState();
  beforeEach(() => {
    state().reset();
    state().setBodies(1);
  });
  const usedId = () => state().properties[0].materialId;

  test("an unused material, with another left, can be deleted", () => {
    state().createMaterial(ALUMINIUM);
    const unused = state().materials.find((m) => m.id !== usedId());
    if (!unused) throw new Error("no second material");
    expect(canDeleteMaterial(state(), unused.id)).toBe(true);
    state().deleteMaterial(unused.id);
    expect(state().materials.map((m) => m.id)).toEqual([usedId()]);
  });

  test("a material a body uses is refused", () => {
    state().createMaterial(ALUMINIUM);
    expect(canDeleteMaterial(state(), usedId())).toBe(false);
    expect(() => state().deleteMaterial(usedId())).toThrow(/used by/);
  });

  test("the last material is refused", () => {
    state().setBodies(0);
    expect(state().materials).toHaveLength(1);
    const only = state().materials[0].id;
    expect(canDeleteMaterial(state(), only)).toBe(false);
    expect(() => state().deleteMaterial(only)).toThrow(/last material/);
  });
});
