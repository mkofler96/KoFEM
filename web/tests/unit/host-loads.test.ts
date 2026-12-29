// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The faces a joint of the host's part acts on, and the supports, loads and
// couplings made of them (lib/hostLoads).

import { beforeEach, expect, test } from "bun:test";
import "../support/browser-globals.mjs";
import type { CadFaceProperties } from "../../src/lib/cadFaceProperties";

const { useModelStore } = await import("../../src/store/modelStore");
const { applyHostLoads, facesAround } = await import("../../src/lib/hostLoads");

type Vec3 = [number, number, number];
interface Tube {
  centre: number;
  radius: number;
  kind?: "cone";
}

// Open tubes along y, one CAD face each, centred at x = centre.
function tubes(list: Tube[]) {
  const points: Vec3[] = [];
  const triangles: Vec3[] = [];
  const faceIds: number[] = [];
  const cadFaces = list.map(({ centre, radius, kind }, index) => {
    const start = points.length;
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * 2 * Math.PI;
      const [x, z] = [
        centre + radius * Math.cos(angle),
        radius * Math.sin(angle),
      ];
      points.push([x, -5, z], [x, 5, z]);
      const [a, b] = [start + 2 * i, start + ((2 * i + 2) % 24)];
      triangles.push([a, b, a + 1], [b, b + 1, a + 1]);
      faceIds.push(index + 1, index + 1);
    }
    const axis: Vec3 = [0, -1, 0];
    return (
      kind
        ? { kind, area: 1, axis }
        : { kind: "cylinder", area: 1, axis, radius }
    ) as CadFaceProperties;
  });
  const surface = { points, triangles, faceIds, bodyIds: faceIds.map(() => 1) };
  return { surface, cadFaces };
}

const joint = (x: number, axis: Vec3 = [0, 2, 0]) => ({
  name: "Elbow",
  at: [x, 40, 0] as Vec3,
  axis,
});

test("a joint is on the innermost round face around its axis", () => {
  const { surface, cadFaces } = tubes([
    { centre: 0, radius: 58 },
    { centre: 475, radius: 48 },
    { centre: 475, radius: 24 },
    { centre: 475, radius: 10, kind: "cone" },
    { centre: 470, radius: 5 },
  ]);
  const at = (x: number, axis?: Vec3) =>
    facesAround(joint(x, axis), surface, cadFaces);
  expect(at(0)).toEqual([1]);
  expect(at(475)).toEqual([3]);
  expect(at(475.005)).toEqual([3]);
  expect(at(476)).toEqual([]);
  expect(at(0, [1, 0, 0])).toEqual([]);
});

beforeEach(() => useModelStore.getState().reset());

test("one joint is held, the others carry their force and moment", () => {
  const { surface } = tubes([
    { centre: 0, radius: 58 },
    { centre: 475, radius: 48 },
  ]);
  useModelStore.setState({
    nodes: surface.points.map(([x, y, z], id) => ({ id, x, y, z })),
    surfaceTriangles: surface.triangles,
    surfaceFaceIds: surface.faceIds,
  });
  const acceleration = {
    atOrigin: [0, 0, -9810] as Vec3,
    gradient: Array.from({ length: 9 }, () => 0),
  };
  applyHostLoads({
    faces: [[1], [2]],
    loads: {
      held: { ...joint(0), name: "Shoulder" },
      acting: [{ ...joint(475), force: [0, 0, -137], moment: [0, 0, 0] }],
      acceleration,
    },
  });
  const model = useModelStore.getState();
  expect(model.couplingGroups).toMatchObject([
    { name: "Shoulder", kind: "kinematic", point: [0, 40, 0] },
    { name: "Elbow", kind: "distributing", point: [475, 40, 0] },
  ]);
  expect(model.couplingGroups.map(({ faces }) => faces[0].cadFaceId)).toEqual([
    1, 2,
  ]);
  const [shoulder, elbow] = model.couplingGroups.map(
    (group) => group.refNodeId,
  );
  expect(model.bcGroups.map(({ name }) => name)).toEqual(["Shoulder"]);
  expect(model.constraints.map(({ nodeId, dof }) => [nodeId, dof])).toEqual(
    [0, 1, 2, 3, 4, 5].map((dof) => [shoulder, dof]),
  );
  // No group for a moment of nothing.
  expect(model.loadGroups.map(({ name }) => name)).toEqual(["Elbow"]);
  expect(model.loads).toEqual([{ nodeId: elbow, dof: 2, value: -137 }]);
  expect(model.acceleration).toEqual(acceleration);
});
