// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam elements (CBEAM, KOF-550) in the solve's TypeScript: a beam joined to
// a solid routes to the coupled solve, a beam with shells is refused with a
// reason, and supports and loads on a beam's end face act on its end node —
// a clamp holds all six DOFs, and a load is the force the load card reports.

import { expect, test } from "bun:test";
import type {
  Constraint,
  Element,
  Node,
  Property,
  SurfaceLoad,
  TopOptPayload,
  VolumeSolveModel,
} from "../../src/workers/solverTypes";
import { routeSolve, routeTopOpt } from "../../src/lib/solve/route";
import { withBeamEndClamps, type BeamEndFace } from "../../src/lib/solve/beams";
import { distributeSurfaceLoad } from "../../src/lib/solveLoads";
import { faceKey, loadableFaceKeys } from "../../src/store/boundaryRebuild";

// One tet with its face x = 0 … and a beam of two elements from that face's
// side out to x = 30, its section 10 × 10.
const nodes: Node[] = [
  { id: 1, x: 0, y: 0, z: 0 },
  { id: 2, x: 0, y: 10, z: 0 },
  { id: 3, x: 0, y: 0, z: 10 },
  { id: 4, x: -5, y: 3, z: 3 },
  { id: 5, x: 0, y: 10 / 3, z: 10 / 3 },
  { id: 6, x: 15, y: 10 / 3, z: 10 / 3 },
  { id: 7, x: 30, y: 10 / 3, z: 10 / 3 },
];
const tet: Element = {
  id: 1,
  type: "CTETRA",
  nodeIds: [1, 2, 3, 4],
  propertyId: 1,
};
const beams: Element[] = [
  { id: 2, type: "CBEAM", nodeIds: [5, 6], propertyId: 2 },
  { id: 3, type: "CBEAM", nodeIds: [6, 7], propertyId: 2 },
];
const tri: Element = {
  id: 4,
  type: "CTRIA3",
  nodeIds: [1, 2, 3],
  propertyId: 3,
};
const AREA = 100;
const beamProperty: Property = {
  id: 2,
  materialId: 1,
  discretization: "beam",
  beam: {
    area: AREA,
    iy: 833.33,
    iz: 833.33,
    iyz: 0,
    torsionConstant: 1406,
    shearAreas: [83.3, 83.3],
    sectionY: [0, 1, 0],
  },
};
const base: VolumeSolveModel = {
  kind: "volume",
  nodes,
  elements: [tet, ...beams],
  materials: [
    {
      id: 1,
      name: "Steel",
      young: 210000,
      poisson: 0.3,
      density: 7.85e-9,
      law: "linearElastic",
    },
  ],
  properties: [{ id: 1, materialId: 1, discretization: "solid" }, beamProperty],
  constraints: [],
  loads: [],
  beamJoints: [{ endNodeId: 5, faceTriangles: [[1, 2, 3]] }],
};
function positionOf(nodeId: number): [number, number, number] {
  const node = nodes[nodeId - 1];
  return [node.x, node.y, node.z];
}
const shellProperty: Property = {
  id: 3,
  materialId: 1,
  discretization: "shell",
  thickness: 1,
};

test("a beam joined to a solid routes to the coupled solve", () => {
  expect(routeSolve(base)).toEqual({ path: "coupled" });
});

test("a beam in a model with shell elements is refused with a reason", () => {
  const model: VolumeSolveModel = {
    ...base,
    elements: [...base.elements, tri],
    properties: [...base.properties, shellProperty],
  };
  expect(() => routeSolve(model)).toThrow(/beam.*shell/i);
});

test("a beam in a model with a body marked Shell is refused with a reason", () => {
  const model: VolumeSolveModel = {
    ...base,
    properties: [...base.properties, shellProperty],
  };
  expect(() => routeSolve(model)).toThrow(/beam.*shell/i);
});

test("a model of beams alone is refused with a reason", () => {
  const model: VolumeSolveModel = { ...base, elements: beams };
  expect(() => routeSolve(model)).toThrow(/beam/i);
});

test("a beam joined to quadratic tetrahedra routes to the coupled solve", () => {
  expect(routeSolve({ ...base, elementOrder: 2 })).toEqual({ path: "coupled" });
});

test("one load on a beam end face and a solid face is refused on quadratic tetrahedra, with a reason", () => {
  const model: VolumeSolveModel = {
    ...base,
    surfaceLoads: [
      { type: "force", faces: [[7], [1, 2, 4]], force: [0, 100, 0] },
    ],
  };
  expect(routeSolve(model)).toEqual({ path: "coupled" });
  expect(() => routeSolve({ ...model, elementOrder: 2 })).toThrow(
    /beam end face.*solid face/i,
  );
});

test("a beam with an element order other than 1 or 2 is refused with a reason", () => {
  expect(() => routeSolve({ ...base, elementOrder: 3 })).toThrow(
    /beam.*order 3/i,
  );
});

test("the topology optimizer refuses a model with beams", () => {
  const payload = {
    ...base,
    settings: { method: "simp", constraints: {} },
  } as unknown as TopOptPayload;
  expect(() => routeTopOpt(payload)).toThrow(/beam/i);
});

// The beam's end faces, as the Rust module finds them (checked in
// tests/integration/beam-solid-rust.test.mjs): the free end at node 7, the
// joined end at node 5.
const ENDS = new Map<number, BeamEndFace>([
  [5, { area: AREA, outward: [-1, 0, 0] }],
  [7, { area: AREA, outward: [1, 0, 0] }],
]);

test("a clamp on a beam end face holds all six DOFs of its end node", () => {
  const ends = ENDS;
  const clamp: Constraint[] = [0, 1, 2].map((dof) => ({
    nodeId: 7,
    dof,
    group: 0,
  }));
  const held = withBeamEndClamps(clamp, ends);
  expect(held.map((c) => [c.dof, c.group])).toEqual([
    [0, 0],
    [1, 0],
    [2, 0],
    [3, 0],
    [4, 0],
    [5, 0],
  ]);
  // A roller holds what it names; a driven end is not built in; a solid
  // node is left as it is.
  const roller: Constraint[] = [{ nodeId: 7, dof: 2, group: 0 }];
  expect(withBeamEndClamps(roller, ends)).toEqual(roller);
  const driven: Constraint[] = [0, 1, 2].map((dof) => ({
    nodeId: 7,
    dof,
    prescribedValue: dof === 0 ? 0.1 : 0,
  }));
  expect(withBeamEndClamps(driven, ends)).toEqual(driven);
  const solid: Constraint[] = [0, 1, 2].map((dof) => ({ nodeId: 1, dof }));
  expect(withBeamEndClamps(solid, ends)).toEqual(solid);
});

// The nodal forces of one surface load, per node id.
function nodalForces(load: SurfaceLoad): Map<number, number[]> {
  const ends = ENDS;
  const out = new Map<number, number[]>();
  distributeSurfaceLoad(
    load,
    positionOf,
    (nodeId) => {
      let entry = out.get(nodeId);
      if (entry === undefined) {
        entry = [0, 0, 0];
        out.set(nodeId, entry);
      }
      return { force: entry as [number, number, number], moment: [0, 0, 0] };
    },
    [],
    (nodeId) => ends.get(nodeId),
  );
  return out;
}

test("a force on a beam end face is that force at the end node", () => {
  const forces = nodalForces({
    type: "force",
    faces: [[7]],
    force: [10, -20, 30],
  });
  expect([...forces.keys()]).toEqual([7]);
  expect(forces.get(7)).toEqual([10, -20, 30]);
});

test("a pressure and a traction on a beam end face act over the section's area", () => {
  const pressed = nodalForces({ type: "pressure", faces: [[7]], pressure: 2 });
  // Pressure pushes against the outward axis, +x at the free end.
  expect(pressed.get(7)).toEqual([-2 * AREA, 0, 0]);
  const pulled = nodalForces({
    type: "traction",
    faces: [[7]],
    force: [0, 0.5, 0],
  });
  expect(pulled.get(7)).toEqual([0, 0.5 * AREA, 0]);
});

test("a force over a beam end face and a solid face is shared by area", () => {
  // The tet face 1-2-3 has area 50; the beam end 100.
  const forces = nodalForces({
    type: "force",
    faces: [[7], [1, 2, 3]],
    force: [0, 0, 150],
  });
  expect(forces.get(7)?.[2]).toBeCloseTo(100, 10);
  const solid = [1, 2, 3].reduce((sum, id) => {
    const force = forces.get(id);
    if (force === undefined) throw new Error(`node ${id} got no force`);
    return sum + force[2];
  }, 0);
  expect(solid).toBeCloseTo(50, 10);
});

test("a one-node face that is no beam end is refused", () => {
  expect(() =>
    nodalForces({ type: "force", faces: [[6]], force: [1, 0, 0] }),
  ).toThrow(/beam end/);
});

test("a beam's end faces are loadable, its inner nodes are not", () => {
  const loadable = loadableFaceKeys(base.elements);
  expect(loadable.has(faceKey([7]))).toBe(true);
  expect(loadable.has(faceKey([5]))).toBe(true);
  expect(loadable.has(faceKey([6]))).toBe(false);
});
