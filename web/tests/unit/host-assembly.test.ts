// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What a host hands over with an assembly: a material for each body
// (lib/hostMaterials), and bolts in place of their bodies (lib/hostBolts).

import { beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import type { CadFaceProperties } from "../../src/lib/cadFaceProperties";

const { useModelStore } = await import("../../src/store/modelStore");
const { applyHostMaterials } = await import("../../src/lib/hostMaterials");
const { holesOf, prepareHostBolts } = await import("../../src/lib/hostBolts");

type Vec3 = [number, number, number];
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

// Holes along z, one CAD face each.
function holes(
  list: { x: number; radius: number; from: number; to: number }[],
) {
  const points: Vec3[] = [];
  const triangles: Vec3[] = [];
  const faceIds: number[] = [];
  const cadFaces = list.map(({ x, radius, from, to }, index) => {
    const start = points.length;
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * 2 * Math.PI;
      const at = [x + radius * Math.cos(angle), radius * Math.sin(angle)];
      points.push([at[0], at[1], from], [at[0], at[1], to]);
      const [a, b] = [start + 2 * i, start + ((2 * i + 2) % 24)];
      triangles.push([a, b, a + 1], [b, b + 1, a + 1]);
      faceIds.push(index + 1, index + 1);
    }
    const axis: Vec3 = [0, 0, 1];
    return { kind: "cylinder", area: 1, axis, radius } as CadFaceProperties;
  });
  const surface = { points, triangles, faceIds, bodyIds: faceIds };
  return { surface, cadFaces };
}

const flanges = holes([
  { x: 0, radius: 4.5, from: 0, to: 5 }, // clearance
  { x: 0, radius: 3.4, from: 5, to: 25 }, // core, deeper than the bolt
  { x: 0, radius: 7, from: -6, to: 0 }, // counterbore of the head
  { x: 0, radius: 4, from: 40, to: 45 }, // on the axis, beyond the bolt
  { x: 30, radius: 4, from: 0, to: 5 }, // the next bolt's
]);
const bolt = (x: number, name = "Bolt") => ({
  name,
  from: [x, 0, -6] as Vec3,
  to: [x, 0, 20] as Vec3,
  radius: 4,
});

test("a bolt is in the holes along it, not in its counterbore", () => {
  expect(holesOf(bolt(0), flanges.surface, flanges.cadFaces)).toEqual([1, 2]);
  expect(holesOf(bolt(30), flanges.surface, flanges.cadFaces)).toEqual([5]);
  expect(holesOf(bolt(10), flanges.surface, flanges.cadFaces)).toEqual([]);
});

test("a countersunk head holds the part its cone is in", () => {
  // Sampled where the cone is widest and narrowest.
  const cone = (x: number, wide: number) => {
    const { surface, cadFaces } = holes([
      { x, radius: 4, from: 5, to: 25 },
      { x, radius: wide, from: 0, to: 4 },
    ]);
    surface.points.forEach((point, i) => {
      if (point[2] !== 4) return;
      const angle = (Math.floor((i - 24) / 2) / 12) * 2 * Math.PI;
      point[0] = x + 4 * Math.cos(angle);
      point[1] = 4 * Math.sin(angle);
    });
    const axis: Vec3 = [0, 0, -1];
    cadFaces[1] = { kind: "cone", area: 1, axis };
    return holesOf(bolt(0), surface, cadFaces);
  };
  expect(cone(0, 8)).toEqual([1, 2]);
  // The part itself is conical there.
  expect(cone(0, 40)).toEqual([1]);
  // Rounded numbers, then a cone of something else beside the bolt.
  expect(cone(0.005, 8)).toEqual([1, 2]);
  expect(cone(2, 6)).toEqual([]);
});

test("bolts wait for the mesh as rigid couplings, and one without a hole is named", () => {
  useModelStore.setState({
    stepSurface: flanges.surface,
    cadFaces: flanges.cadFaces,
  });
  expect(() =>
    prepareHostBolts([bolt(0, "A"), bolt(10, "Loose"), bolt(30, "B")]),
  ).toThrow("Loose");
  const waiting = model().waitingGroups.couplings.map(({ group }) => group);
  expect(waiting.map(({ name, kind, point }) => [name, kind, point])).toEqual([
    ["A", "kinematic", [0, 0, 7]],
    ["B", "kinematic", [30, 0, 7]],
  ]);
  expect(new Set(waiting.map(({ refNodeId }) => refNodeId)).size).toBe(2);

  // The first mesh puts them on its nodes.
  const { points, triangles, faceIds } = flanges.surface;
  model().applyMeshResult(
    points.map(([x, y, z], id) => ({ id, x, y, z })),
    [],
    { max: 5, min: 1, regions: {}, faces: {} },
    triangles,
    faceIds,
    undefined,
    [],
    { midSurfaceLinks: null, shellRoutes: [] },
    [],
  );
  expect(model().waitingGroups.couplings).toEqual([]);
  expect(
    model().couplingGroups.map(({ name, faces }) => [
      name,
      faces.map(({ nodeIds }) => nodeIds.length),
    ]),
  ).toEqual([
    ["A", [24, 24]],
    ["B", [24]],
  ]);
});
