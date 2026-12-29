// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Supports, loads and materials made with their name, and those put on a
// coupling that waits for the first mesh (lib/waitingGroups).

import { beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");

const model = () => useModelStore.getState();
beforeEach(() => model().reset());

const pick = (nodeId: number) => ({
  nodeIds: [nodeId],
  geometry: "point" as const,
  label: "Point 1",
});

test("a group takes the name it is given, or is numbered", () => {
  model().createBcGroup([pick(1)], [0], [0], " Wall ");
  model().createBcGroup([pick(2)], [0], [0]);
  model().createLoadGroup([pick(3)], 0, 5, "force", undefined, "Pull");
  model().createLoadGroup([pick(3)], 0, 5);
  expect(model().bcGroups[0].name).toBe("Wall");
  expect(model().bcGroups[1].name).toContain("2");
  expect(model().loadGroups[0].name).toBe("Pull");
  expect(model().loadGroups[1].name).toContain("2");
  expect(() => model().createBcGroup([], [], [], " ")).toThrow("blank");
  expect(model().bcGroups).toHaveLength(2);
});

test("a new material is told by its id", () => {
  const id = model().createMaterial({
    ...{ name: "Oak", young: 11000, poisson: 0.3, density: 7e-10 },
    law: "linearElastic",
  });
  expect(model().materials.find((each) => each.id === id)?.name).toBe("Oak");
});

test("what is put on a waiting coupling's point waits with it", () => {
  const face = {
    nodeIds: [],
    cadFaceId: 1,
    geometry: "face" as const,
    label: "Face 1",
  };
  const point = model().prepareCouplingGroup(
    "Joint",
    [face],
    [0, 0, 0],
    "kinematic",
    [0, 1, 2],
  );
  model().createBcGroup([pick(point)], [0], [0], "Joint");
  model().createLoadGroup([pick(point)], 2, 5);
  expect(model().constraints).toEqual([]);
  expect(model().loads).toEqual([]);
  const { bcEntries, loadEntries } = model().waitingGroups;
  expect(bcEntries.map(({ groupId }) => groupId)).toEqual([
    model().bcGroups[0].id,
  ]);
  expect(loadEntries.map(({ groupId }) => groupId)).toEqual([
    model().loadGroups[0].id,
  ]);
});
