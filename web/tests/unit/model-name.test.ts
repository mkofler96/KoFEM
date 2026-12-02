// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A model keeps its name through a mesh (KOF-543). Meshing used to rename the
// model to the mesh kind ("Volume mesh"), so every download was named after
// the mesh rather than the part.

import { beforeEach, expect, test } from "bun:test";

// The store reads the sidebar width from localStorage and the theme from
// matchMedia when it is created; bun has neither.
const memory = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memory.set(k, v);
    },
    removeItem: (k: string) => {
      memory.delete(k);
    },
  },
  window: Object.assign(globalThis, {
    matchMedia: () => ({
      matches: false,
      // The theme never changes in a test, so nobody needs to hear of it.
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  }),
});

const { useModelStore } = await import("../../src/store/modelStore");

const sizes = { max: 1, min: 0.1, regions: {}, faces: {} };

beforeEach(() => {
  useModelStore.getState().reset();
  useModelStore.setState({ modelName: "Wall bracket" });
});

test("a volume mesh keeps the model's name", () => {
  useModelStore.getState().applyMeshResult(
    [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 0, y: 1, z: 0 },
      { id: 4, x: 0, y: 0, z: 1 },
    ],
    [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
    sizes,
  );
  expect(useModelStore.getState().modelName).toBe("Wall bracket");
});

test("an import names the model", () => {
  useModelStore.getState().setModelName("tube");
  expect(useModelStore.getState().modelName).toBe("tube");
});
