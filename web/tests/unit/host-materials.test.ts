// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The materials a host hands over with an assembly, one for each body
// (lib/hostMaterials).

import { beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { applyHostMaterials } = await import("../../src/lib/hostMaterials");

const model = () => useModelStore.getState();
beforeEach(() => model().reset());

const IRON = { name: "Iron", young: 1e5, poisson: 0.26, density: 7e-9 };
const OAK = { name: "Oak", young: 1.1e4, poisson: 0.3, density: 7e-10 };
const bodies = (count: number) =>
  useModelStore.setState({
    properties: Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      materialId: 1,
    })),
  });

test("bodies of one material share it, and steel does not stay behind", () => {
  bodies(3);
  applyHostMaterials([IRON, OAK, { ...IRON }]);
  expect(model().materials.map(({ name }) => name)).toEqual(["Iron", "Oak"]);
  expect(model().materials[0].yieldStrength).toBeUndefined();
  const [a, b, c] = model().properties.map(({ materialId }) => materialId);
  expect(a).toBe(c);
  expect(a).not.toBe(b);
});

test("a body whose material is not known waits for the user to choose", () => {
  bodies(2);
  applyHostMaterials([IRON, null]);
  const [iron, open] = model().properties;
  expect(iron.materialUnconfirmed).toBeUndefined();
  expect(open.materialUnconfirmed).toBe(true);
  // KoFEM's own steel does not stay next to the host's.
  expect(model().materials.map(({ name }) => name)).toEqual(["Iron"]);
  model().assignBodyMaterial(2, iron.materialId);
  expect(model().properties[1].materialUnconfirmed).toBeUndefined();
});

test("materials for another number of bodies are refused", () => {
  bodies(2);
  expect(() => applyHostMaterials([IRON])).toThrow("2 bodies");
});
