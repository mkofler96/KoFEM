// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The joints and bolts a page around KoFEM hands over, on the CAD faces of the
// open part (lib/hostLoads, lib/hostBolts): they wait for the mesh, and the
// first one puts them on its nodes. Which faces they are is tested in
// crates/kofem-fem/tests/round_faces.rs.

import { beforeAll, beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import { loadFem } from "../support/wasm.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const { prepareHostLoads } = await import("../../src/lib/hostLoads");
const { prepareHostBolts } = await import("../../src/lib/hostBolts");

const model = () => useModelStore.getState();
beforeAll(loadFem);
beforeEach(() => model().reset());

// Holes along z, one CAD face each, each in the body it names.
function open(holes) {
  const points = [];
  const triangles = [];
  const faceIds = [];
  const bodyIds = [];
  const cadFaces = holes.map(({ x, radius, from, to, body = 1 }, index) => {
    const start = points.length;
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * 2 * Math.PI;
      const at = [x + radius * Math.cos(angle), radius * Math.sin(angle)];
      points.push([...at, from], [...at, to]);
      const [a, b] = [start + 2 * i, start + ((2 * i + 2) % 24)];
      triangles.push([a, b, a + 1], [b, b + 1, a + 1]);
      faceIds.push(index + 1, index + 1);
      bodyIds.push(body, body);
    }
    return {
      kind: "cylinder",
      area: 1,
      axis: [0, 0, 1],
      radius,
      extent: {
        from: [x, 0, from],
        to: [x, 0, to],
        radii: [radius, radius],
        hollow: true,
      },
    };
  });
  useModelStore.setState({
    stepSurface: { points, triangles, faceIds, bodyIds },
    cadFaces,
    properties: [...new Set(bodyIds)].map((id) => ({ id, materialId: 1 })),
  });
}

function mesh() {
  const { points, triangles, faceIds } = model().stepSurface;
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
}

const joint = (x, name) => ({ name, at: [x, 0, 40], axis: [0, 0, 2] });
const weight = { atOrigin: [0, 0, -9810], gradient: Array(9).fill(0) };

test("one joint is held, the others carry their force and moment", async () => {
  open([
    { x: 0, radius: 58, from: -5, to: 5 },
    { x: 475, radius: 48, from: -5, to: 5 },
  ]);
  await prepareHostLoads({
    held: joint(0, "Shoulder"),
    acting: [
      { ...joint(475, "Elbow"), force: [0, 0, -137], moment: [0, 0, 0] },
    ],
    acceleration: weight,
  });
  expect(model().constraints).toEqual([]);
  expect(model().loads).toEqual([]);

  mesh();
  expect(model().remeshNotice).toBeNull();
  expect(model().couplingGroups).toMatchObject([
    { name: "Shoulder", kind: "kinematic", point: [0, 0, 40] },
    { name: "Elbow", kind: "distributing", point: [475, 0, 40] },
  ]);
  expect(model().couplingGroups.map(({ faces }) => faces[0].cadFaceId)).toEqual(
    [1, 2],
  );
  const [shoulder, elbow] = model().couplingGroups.map(
    ({ refNodeId }) => refNodeId,
  );
  expect(model().bcGroups.map(({ name }) => name)).toEqual(["Shoulder"]);
  expect(model().constraints.map(({ nodeId, dof }) => [nodeId, dof])).toEqual(
    [0, 1, 2, 3, 4, 5].map((dof) => [shoulder, dof]),
  );
  // No group for a moment of nothing.
  expect(model().loadGroups.map(({ name }) => name)).toEqual(["Elbow"]);
  expect(model().loads).toEqual([{ nodeId: elbow, dof: 2, value: -137 }]);
  expect(model().acceleration).toEqual(weight);
});

test("a joint without a round face is named, and nothing is put on", async () => {
  open([{ x: 0, radius: 58, from: -5, to: 5 }]);
  const loads = {
    held: joint(0, "Shoulder"),
    acting: [{ ...joint(9, "Elbow"), force: [1, 0, 0], moment: [0, 0, 0] }],
    acceleration: weight,
  };
  await expect(prepareHostLoads(loads)).rejects.toThrow("Elbow");
  expect(model().waitingGroups.couplings).toEqual([]);
  expect(model().acceleration).toBeNull();
});

const bolt = (x, name) => ({
  name,
  from: [x, 0, -6],
  to: [x, 0, 20],
  radius: 4,
});

test("bolts wait for the mesh as rigid couplings", async () => {
  open([
    { x: 0, radius: 4.5, from: 0, to: 5 },
    { x: 0, radius: 3.4, from: 5, to: 25, body: 2 },
    { x: 30, radius: 4, from: 0, to: 5 },
  ]);
  await prepareHostBolts([bolt(0, "A"), bolt(30, "B")]);
  const waiting = model().waitingGroups.couplings.map(({ group }) => group);
  expect(waiting.map(({ name, kind, point }) => [name, kind, point])).toEqual([
    ["A", "kinematic", [0, 0, 7]],
    ["B", "kinematic", [30, 0, 7]],
  ]);
  expect(new Set(waiting.map(({ refNodeId }) => refNodeId)).size).toBe(2);

  mesh();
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

test("a bolt in no hole, and a body a bolt does not hold, are named", async () => {
  open([
    { x: 0, radius: 4.5, from: 0, to: 5 },
    { x: 0, radius: 6, from: 5, to: 25, body: 2 },
  ]);
  const said = await prepareHostBolts([bolt(0, "A"), bolt(90, "Lost")]).then(
    () => "",
    (error) => error.message,
  );
  expect(said).toContain("Lost");
  expect(said).toMatch(/A goes through .*2.*Ø 12 mm/);
  expect(
    model().waitingGroups.couplings.map(({ group }) => group.name),
  ).toEqual(["A"]);
});

test("geometry that does not say where its round faces are is refused", async () => {
  open([{ x: 0, radius: 4, from: 0, to: 20 }]);
  useModelStore.setState({
    cadFaces: [{ kind: "cylinder", area: 1, axis: [0, 0, 1], radius: 4 }],
  });
  await expect(prepareHostBolts([bolt(0, "A")])).rejects.toThrow("CAD face 1");
});
