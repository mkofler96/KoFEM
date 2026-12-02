// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A body becomes 2D in the store (KOF-522): its element type, its basis (a
// planar face or a cut plane) with the thickness or depth prefilled from the
// measured depth, the face pick that sets the basis, and the 2D mesh that
// replaces the volume mesh and keeps the supports and loads on their faces.

import { beforeEach, describe, expect, test } from "bun:test";
import type { PlaneBasisMesh, PlaneFrame } from "../../src/lib/planeBasis";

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
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  }),
});

const { useModelStore } = await import("../../src/store/modelStore");

const TOP: PlaneFrame = {
  origin: [0, 0, 5],
  u: [1, 0, 0],
  v: [0, 1, 0],
  normal: [0, 0, 1],
};
const sizes = { max: 1, min: 0.1, regions: {}, faces: {} };

// A geometry of two bodies: body 1 a plate whose top (face 7) is planar and
// whose face 5 is a hole; body 2 owns face 9.
function importTwoBodies(): void {
  const state = useModelStore.getState();
  state.reset();
  const cadFaces = Array.from({ length: 9 }, (_, k) =>
    k + 1 === 5
      ? {
          kind: "cylinder" as const,
          area: 10,
          axis: [0, 0, 1] as const,
          radius: 1,
        }
      : {
          kind: "plane" as const,
          area: 10,
          normal: [0, 0, 1] as [number, number, number],
        },
  );
  state.setStepBytes(new Uint8Array([1]), cadFaces as never);
  state.setStepSurface({
    points: [
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0],
    ],
    triangles: [
      [0, 1, 2],
      [0, 1, 2],
      [0, 1, 2],
    ],
    bodyIds: [1, 1, 2],
    faceIds: [7, 5, 9],
  });
  state.setBodies(2);
}

const body = (id: number) =>
  useModelStore.getState().properties.find((p) => p.id === id);

describe("a body's 2D type and basis", () => {
  beforeEach(importTwoBodies);

  test("a body can be plane stress or plane strain", () => {
    useModelStore.getState().setBodyDiscretization(1, "planeStress");
    expect(body(1)?.discretization).toBe("planeStress");
    useModelStore.getState().setBodyDiscretization(1, "planeStrain");
    expect(body(1)?.discretization).toBe("planeStrain");
  });

  test("setting the basis prefills the thickness with the measured depth", () => {
    const state = useModelStore.getState();
    state.setBodyDiscretization(1, "planeStress");
    state.setBodyPlaneBasis(1, {
      basis: { kind: "face", face: 7 },
      frame: TOP,
      depth: 5,
    });
    expect(body(1)?.planeBasis?.basis).toEqual({ kind: "face", face: 7 });
    expect(body(1)?.planeThickness).toBe("5");
  });

  test("a body that is no prism along the normal leaves the thickness empty", () => {
    const state = useModelStore.getState();
    state.setBodyDiscretization(1, "planeStrain");
    state.setBodyPlaneThickness(1, "12");
    state.setBodyPlaneBasis(1, {
      basis: { kind: "plane", origin: [0, 0, 1], normal: [0, 0, 1] },
      frame: TOP,
      depth: null,
    });
    expect(body(1)?.planeThickness).toBe("");
  });

  test("the thickness is kept as typed", () => {
    const state = useModelStore.getState();
    state.setBodyDiscretization(1, "planeStress");
    state.setBodyPlaneThickness(1, "2.5");
    expect(body(1)?.planeThickness).toBe("2.5");
  });

  test("switching between the 2D types keeps the basis and thickness", () => {
    const state = useModelStore.getState();
    state.setBodyDiscretization(1, "planeStress");
    state.setBodyPlaneBasis(1, {
      basis: { kind: "face", face: 7 },
      frame: TOP,
      depth: 5,
    });
    state.setBodyDiscretization(1, "planeStrain");
    expect(body(1)?.planeBasis?.basis).toEqual({ kind: "face", face: 7 });
    expect(body(1)?.planeThickness).toBe("5");
  });

  test("going back to Solid drops the basis and thickness", () => {
    const state = useModelStore.getState();
    state.setBodyDiscretization(1, "planeStress");
    state.setBodyPlaneBasis(1, {
      basis: { kind: "face", face: 7 },
      frame: TOP,
      depth: 5,
    });
    state.setBodyDiscretization(1, "solid");
    expect(body(1)?.planeBasis).toBeUndefined();
    expect(body(1)?.planeThickness).toBeUndefined();
  });
});

describe("picking the basis face", () => {
  beforeEach(importTwoBodies);

  test("a planar face of the body is taken", () => {
    const state = useModelStore.getState();
    state.startPlaneBasisPick(1);
    state.choosePlaneBasisFace(7);
    expect(useModelStore.getState().planeBasisPick).toEqual({
      bodyId: 1,
      face: 7,
      error: null,
    });
  });

  test("a curved face is rejected with a short message", () => {
    const state = useModelStore.getState();
    state.startPlaneBasisPick(1);
    state.choosePlaneBasisFace(5);
    expect(useModelStore.getState().planeBasisPick).toEqual({
      bodyId: 1,
      face: null,
      error: "Face 5 is curved. Pick a flat face.",
    });
  });

  test("a face of another body is rejected", () => {
    const state = useModelStore.getState();
    state.startPlaneBasisPick(1);
    state.choosePlaneBasisFace(9);
    expect(useModelStore.getState().planeBasisPick?.error).toBe(
      "Face 9 is not a face of Body 1.",
    );
  });

  test("stopping ends the pick", () => {
    const state = useModelStore.getState();
    state.startPlaneBasisPick(1);
    state.stopPlaneBasisPick();
    expect(useModelStore.getState().planeBasisPick).toBeNull();
  });
});

// The rectangle 0..2 × 0..1 at z = 5, two triangles; its sides on faces 1–4.
const RECTANGLE: PlaneBasisMesh = {
  vertices: Float64Array.from([0, 0, 5, 2, 0, 5, 2, 1, 5, 0, 1, 5]),
  uv: Float64Array.from([0, 0, 2, 0, 2, 1, 0, 1]),
  triangles: Int32Array.from([0, 1, 2, 0, 2, 3]),
  boundaryEdges: Int32Array.from([0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 0, 4]),
  triangleBodies: Int32Array.from([1, 1]),
  frame: TOP,
  depth: 5,
};

describe("the 2D mesh", () => {
  beforeEach(() => {
    importTwoBodies();
    const state = useModelStore.getState();
    state.setBodyDiscretization(1, "planeStress");
    state.setBodyPlaneBasis(1, {
      basis: { kind: "face", face: 7 },
      frame: TOP,
      depth: 5,
    });
  });

  test("replaces the volume mesh with the body's triangles in the plane", () => {
    useModelStore.getState().setModelName("Plate");
    useModelStore.getState().applyPlaneMesh(RECTANGLE, sizes);
    const state = useModelStore.getState();
    expect(state.nodes).toEqual([
      { id: 0, x: 0, y: 0, z: 5 },
      { id: 1, x: 2, y: 0, z: 5 },
      { id: 2, x: 2, y: 1, z: 5 },
      { id: 3, x: 0, y: 1, z: 5 },
    ]);
    expect(state.elements).toEqual([
      { id: 0, type: "CPLANE3", nodeIds: [0, 1, 2], propertyId: 1 },
      { id: 1, type: "CPLANE3", nodeIds: [0, 2, 3], propertyId: 1 },
    ]);
    // The triangles are the basis face, for a face pick on the domain.
    expect(state.surfaceFaceIds).toEqual([7, 7]);
    expect(state.planeMesh).toEqual({
      bodyIds: [1],
      bases: [{ kind: "face", face: 7 }],
      frame: TOP,
      edges: [
        { a: 0, b: 1, face: 1 },
        { a: 1, b: 2, face: 2 },
        { a: 2, b: 3, face: 3 },
        { a: 3, b: 0, face: 4 },
      ],
    });
    // The model keeps its own name (KOF-543).
    expect(state.modelName).toBe("Plate");
  });

  test("each triangle takes its body, and a face basis's triangles their body's face", () => {
    const state = useModelStore.getState();
    state.setBodyDiscretization(2, "planeStress");
    state.setBodyPlaneBasis(2, {
      basis: { kind: "face", face: 9 },
      frame: TOP,
      depth: 5,
    });
    state.applyPlaneMesh(
      { ...RECTANGLE, triangleBodies: Int32Array.from([1, 2]) },
      sizes,
    );
    const after = useModelStore.getState();
    expect(after.elements.map((e) => e.propertyId)).toEqual([1, 2]);
    expect(after.surfaceFaceIds).toEqual([7, 9]);
    expect(after.planeMesh?.bodyIds).toEqual([1, 2]);
  });

  test("a cut plane's triangles lie on no CAD face", () => {
    useModelStore.getState().setBodyPlaneBasis(1, {
      basis: { kind: "plane", origin: [0, 0, 5], normal: [0, 0, 1] },
      frame: TOP,
      depth: 5,
    });
    useModelStore.getState().applyPlaneMesh(RECTANGLE, sizes);
    expect(useModelStore.getState().surfaceFaceIds).toBeNull();
  });

  test("a support picked on a side face moves to the edges on that face", () => {
    const state = useModelStore.getState();
    state.createBcGroup(
      [{ label: "Face 1", nodeIds: [100, 101], cadFaceId: 4 }],
      [0, 1, 2],
      0,
    );
    state.applyPlaneMesh(RECTANGLE, sizes);
    const [group] = useModelStore.getState().bcGroups;
    expect(group.faces[0].nodeIds).toEqual([0, 3]);
  });

  test("a volume mesh drops the 2D mesh", () => {
    const state = useModelStore.getState();
    state.applyPlaneMesh(RECTANGLE, sizes);
    state.applyMeshResult(
      [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 1, y: 0, z: 0 },
        { id: 3, x: 0, y: 1, z: 0 },
        { id: 4, x: 0, y: 0, z: 1 },
      ],
      [{ id: 1, type: "CTETRA", nodeIds: [1, 2, 3, 4], propertyId: 1 }],
      sizes,
    );
    expect(useModelStore.getState().planeMesh).toBeNull();
  });
});
