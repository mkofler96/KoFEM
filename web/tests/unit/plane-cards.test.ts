// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-523: the support and load cards of a 2D model warn, as soon as a group
// is set, about whatever cannot act in the plane, with the solve's own
// refusal (lib/planeLoads), and say the edge length a group acts on instead
// of an area. They check against the 2D mesh's section while it is the mesh
// of the bodies as they are, and against the body's basis alone until then.

import { describe, expect, test } from "bun:test";
import type { PlaneMesh, Property } from "../../src/store/geometrySlice";
import type {
  BcFaceEntry,
  NamedBcGroup,
  NamedLoadGroup,
} from "../../src/store/boundaryGroups";
import type { PlaneFrame } from "../../src/lib/planeBasis";
import { planeCardContext, planeGroupSegments } from "../../src/lib/planeCards";
import {
  planeLoadProblem,
  planeSupportProblem,
} from "../../src/lib/planeLoads";

// A 2 × 1 mm rectangle on the top face 7 (z = 5) of a 5 mm plate, its sides
// on CAD faces 1 (y = 0), 2 (x = 2), 3 (y = 1) and 4 (x = 0).
const TOP: PlaneFrame = {
  origin: [0, 0, 5],
  u: [1, 0, 0],
  v: [0, 1, 0],
  normal: [0, 0, 1],
};
const SIDE: PlaneFrame = {
  origin: [0, 0, 0],
  u: [0, 1, 0],
  v: [0, 0, 1],
  normal: [1, 0, 0],
};
const NODES = [
  { id: 0, x: 0, y: 0, z: 5 },
  { id: 1, x: 2, y: 0, z: 5 },
  { id: 2, x: 2, y: 1, z: 5 },
  { id: 3, x: 0, y: 1, z: 5 },
];
const MESH: PlaneMesh = {
  bodyIds: [1],
  bases: [{ kind: "face", face: 7 }],
  frame: TOP,
  edges: [
    { a: 0, b: 1, face: 1 },
    { a: 1, b: 2, face: 2 },
    { a: 2, b: 3, face: 3 },
    { a: 3, b: 0, face: 4 },
  ],
};

function plate(changes: Partial<Property> = {}): Property[] {
  return [
    {
      id: 1,
      materialId: 1,
      discretization: "planeStress",
      planeBasis: { basis: { kind: "face", face: 7 }, frame: TOP, depth: 5 },
      planeThickness: "5",
      ...changes,
    },
  ];
}

const onFace = (id: number, face: number): BcFaceEntry => ({
  id,
  label: `Face ${id}`,
  nodeIds: [],
  cadFaceId: face,
});

function force(components: [number, number, number], face = 2): NamedLoadGroup {
  return {
    id: 1,
    name: "Pull",
    kind: "force",
    dof: 0,
    totalForce: 0,
    components,
    faces: [onFace(1, face)],
  };
}

function moment(components: [number, number, number]): NamedLoadGroup {
  return {
    id: 2,
    name: "Twist",
    kind: "moment",
    dof: 3,
    totalForce: 0,
    components,
    faces: [onFace(1, 2)],
  };
}

const support = (dofs: number[]): NamedBcGroup => ({
  id: 1,
  name: "Fixed",
  dofs,
  values: dofs.map(() => 0),
  faces: [onFace(1, 4)],
});

function contextOf(mesh: PlaneMesh | null) {
  const context = planeCardContext(plate(), mesh);
  if (context?.section == null) throw new Error("the plate has a plane");
  return { ...context, section: context.section };
}
const meshed = () => contextOf(MESH);

describe("planeCardContext", () => {
  test("a model without 2D bodies has no card warnings", () => {
    expect(
      planeCardContext(
        [{ id: 1, materialId: 1, discretization: "solid" }],
        null,
      ),
    ).toBeNull();
  });

  test("the element type changed back to Solid clears them", () => {
    expect(
      planeCardContext(plate({ discretization: "solid" }), MESH),
    ).toBeNull();
  });

  test("a 2D body without a basis has no plane yet, never 3D figures", () => {
    expect(planeCardContext(plate({ planeBasis: undefined }), null)).toEqual({
      section: null,
      thickness: null,
    });
  });

  test("2D bodies the Mesh step refuses have no plane either", () => {
    const mixed: Property[] = [
      ...plate(),
      { id: 2, materialId: 1, discretization: "solid" },
    ];
    expect(planeCardContext(mixed, MESH)).toEqual({
      section: null,
      thickness: null,
    });
  });

  test("the 2D mesh of the bodies as they are gives the section's edges", () => {
    expect(meshed()).toEqual({
      section: { frame: TOP, edges: MESH.edges },
      thickness: 5,
    });
  });

  test("before meshing, the basis gives the plane but no edges", () => {
    expect(planeCardContext(plate(), null)).toEqual({
      section: { frame: TOP, edges: null },
      thickness: 5,
    });
  });

  test("a basis changed since the mesh checks against the new plane, without edges", () => {
    const changed = plate({
      planeBasis: {
        basis: { kind: "plane", origin: [1, 0, 0], normal: [1, 0, 0] },
        frame: SIDE,
        depth: 2,
      },
    });
    expect(planeCardContext(changed, MESH)).toEqual({
      section: { frame: SIDE, edges: null },
      thickness: 5,
    });
  });

  test("a thickness not typed leaves the traction unknown, not the warning", () => {
    expect(planeCardContext(plate({ planeThickness: "" }), MESH)).toEqual({
      section: { frame: TOP, edges: MESH.edges },
      thickness: null,
    });
  });
});

describe("the card warning", () => {
  test("a purely in-plane force shows none", () => {
    expect(planeLoadProblem(force([0, 100, 0]), meshed().section)).toBeNull();
  });

  test("a force along the normal names its out-of-plane part", () => {
    expect(planeLoadProblem(force([0, 0, 50]), meshed().section)).toBe(
      'Load "Pull": Fz = 50 N is out of the 2D plane. Set it to 0.',
    );
  });

  test("a tilted force with a small normal component names that part", () => {
    expect(planeLoadProblem(force([0, 100, 0.5]), meshed().section)).toBe(
      'Load "Pull": Fz = 0.5 N is out of the 2D plane. Set it to 0.',
    );
  });

  test("a moment about an in-plane axis is named", () => {
    expect(planeLoadProblem(moment([5, 0, 0]), meshed().section)).toBe(
      'Load "Twist" is a moment about an axis in the plane, which a 2D model cannot carry.',
    );
  });

  test("a face parallel to the plane has no edge to act on", () => {
    expect(planeLoadProblem(force([0, 100, 0], 7), meshed().section)).toBe(
      'Load "Pull": Face 1 (CAD face 7) has no edge in the 2D section, so nothing there can carry it.',
    );
  });

  test("a support holding only the normal direction is named", () => {
    expect(planeSupportProblem(support([2]), meshed().section)).toBe(
      'Support "Fixed" holds only the direction along the plane\'s normal, which a 2D model has no displacement in.',
    );
  });

  test("a fixed support holds ux and uy, with no warning", () => {
    expect(
      planeSupportProblem(support([0, 1, 2]), meshed().section),
    ).toBeNull();
  });

  test("changing the basis re-checks the same load against the new normal", () => {
    const side = planeCardContext(
      plate({
        planeBasis: {
          basis: { kind: "plane", origin: [1, 0, 0], normal: [1, 0, 0] },
          frame: SIDE,
          depth: 2,
        },
      }),
      MESH,
    );
    if (side?.section == null) throw new Error("still a 2D model");
    expect(planeLoadProblem(force([0, 0, 50]), side.section)).toBeNull();
    expect(planeLoadProblem(force([50, 0, 0]), side.section)).toBe(
      'Load "Pull": Fx = 50 N is out of the 2D plane. Set it to 0.',
    );
  });
});

describe("planeGroupSegments: what the edge length is measured on", () => {
  test("a group on two side faces gives their section edges, each once", () => {
    expect(
      planeGroupSegments(
        [onFace(1, 2), onFace(2, 3), onFace(3, 2)],
        meshed().section,
        NODES,
      ),
    ).toEqual({
      state: "segments",
      segments: Float64Array.from([2, 0, 5, 2, 1, 5, 2, 1, 5, 0, 1, 5]),
    });
  });

  test("before meshing the edges are not known", () => {
    expect(
      planeGroupSegments([onFace(1, 2)], contextOf(null).section, NODES),
    ).toEqual({ state: "unmeshed" });
  });

  test("a face with no edge in the section has none to measure", () => {
    expect(planeGroupSegments([onFace(1, 7)], meshed().section, NODES)).toEqual(
      { state: "noEdge" },
    );
  });
});
