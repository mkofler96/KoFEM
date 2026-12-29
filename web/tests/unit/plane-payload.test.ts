// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The solve request of a 2D model (KOF-522): the store's 2D mesh, its body's
// type and thickness, and the supports and loads mapped to the section's
// edges, as a PlaneSolveModel (KOF-533), which has no 3D mesh beside it and
// which the route takes to the plane solve. A load that cannot act in the plane refuses the request.

import { describe, expect, test } from "bun:test";
import { planeSolveInput } from "../../src/lib/solve/planePayload";
import { solvePayload, type SolveSource } from "../../src/lib/solve/payload";
import { routeSolve, routeTopOpt } from "../../src/lib/solve/route";
import type { TopOptPayload } from "../../src/workers/solverTypes";
import type { Property } from "../../src/store/geometrySlice";

const FRAME = {
  origin: [0, 0, 5] as [number, number, number],
  u: [1, 0, 0] as [number, number, number],
  v: [0, 1, 0] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
};

const body: Property = {
  id: 1,
  materialId: 7,
  discretization: "planeStress",
  planeBasis: { basis: { kind: "face", face: 7 }, frame: FRAME, depth: 5 },
  planeThickness: "5",
};

const source: SolveSource = {
  nodes: [
    { id: 0, x: 0, y: 0, z: 5 },
    { id: 1, x: 2, y: 0, z: 5 },
    { id: 2, x: 2, y: 1, z: 5 },
    { id: 3, x: 0, y: 1, z: 5 },
  ],
  elements: [
    { id: 0, type: "CPLANE3", nodeIds: [0, 1, 2], propertyId: 1 },
    { id: 1, type: "CPLANE3", nodeIds: [0, 2, 3], propertyId: 1 },
  ],
  materials: [
    { id: 7, name: "Steel", young: 210000, poisson: 0.3, density: 7.85e-9 },
  ],
  properties: [body],
  constraints: [{ nodeId: 0, dof: 0, prescribedValue: 0, group: 0 }],
  loads: [],
  surfaceLoads: [],
  temperature: null,
  elementOrder: 2,
  solverMethod: "amg",
  tieGroups: [],
  couplingGroups: [],
  contactGroups: [],
  surfaceTriangles: null,
  surfaceFaceIds: null,
  largeDeformation: false,
  loadIncrements: 10,
  bcGroups: [
    {
      id: 1,
      name: "Fixed",
      dofs: [0, 1, 2],
      values: [0, 0, 0],
      faces: [{ id: 1, label: "Face 1", nodeIds: [0, 3], cadFaceId: 4 }],
    },
  ],
  loadGroups: [
    {
      id: 1,
      name: "Pull",
      kind: "force",
      dof: 0,
      totalForce: 100,
      components: [100, 0, 0],
      faces: [{ id: 2, label: "Face 1", nodeIds: [1, 2], cadFaceId: 2 }],
    },
  ],
  planeMesh: {
    bodyIds: [1],
    bases: [{ kind: "face", face: 7 }],
    frame: FRAME,
    edges: [
      { a: 0, b: 1, face: 1 },
      { a: 1, b: 2, face: 2 },
      { a: 2, b: 3, face: 3 },
      { a: 3, b: 0, face: 4 },
    ],
    edgeMidpoints: [{ a: 0, b: 1, point: [1, -0.1, 5] }],
  },
};

describe("planeSolveInput", () => {
  test("the 2D mesh, its body's type, thickness and material, and the edge groups", () => {
    expect(planeSolveInput(source)).toEqual({
      idealisation: "plane_stress",
      thickness: 5,
      elementOrder: 2,
      frame: FRAME,
      mesh: {
        vertices: [0, 0, 5, 2, 0, 5, 2, 1, 5, 0, 1, 5],
        triangles: [0, 1, 2, 0, 2, 3],
        edgeMidpoints: [{ a: 0, b: 1, point: [1, -0.1, 5] }],
        materialOfTriangle: [0, 0],
      },
      materials: [{ young_modulus: 210000, poisson_ratio: 0.3 }],
      edgeGroups: [{ edges: [[3, 0]] }, { edges: [[1, 2]] }],
      supports: [{ group: 0, ux: 0, uy: 0 }],
      loads: [{ group: 1, kind: "force", force: [100, 0] }],
    });
  });

  test("plane strain takes the depth", () => {
    const strain = {
      ...source,
      properties: [
        {
          ...body,
          discretization: "planeStrain" as const,
          planeThickness: "40",
        },
      ],
    };
    const input = planeSolveInput(strain);
    expect(input.idealisation).toBe("plane_strain");
    expect(input.thickness).toBe(40);
  });

  test("a body that left 2D since the mesh asks for a new mesh", () => {
    const solid = {
      ...source,
      properties: [{ id: 1, materialId: 7, discretization: "solid" as const }],
    };
    expect(() => planeSolveInput(solid)).toThrow(/Mesh again/);
  });

  test("a basis changed since the mesh asks for a new mesh", () => {
    const moved = {
      ...source,
      properties: [
        {
          ...body,
          planeBasis: {
            basis: {
              kind: "plane" as const,
              origin: [0, 0, 1] as [number, number, number],
              normal: [0, 0, 1] as [number, number, number],
            },
            frame: FRAME,
            depth: 5,
          },
        },
      ],
    };
    expect(() => planeSolveInput(moved)).toThrow(
      "The 2D mesh was made for Body 1, whose element type or basis has changed since. Mesh again.",
    );
  });

  test("a load out of the plane refuses the request, naming it", () => {
    const outOfPlane = {
      ...source,
      loadGroups: [
        {
          ...source.loadGroups[0],
          components: [100, 0, 5] as [number, number, number],
        },
      ],
    };
    expect(() => planeSolveInput(outOfPlane)).toThrow(
      /Load "Pull": Fz = 5 N is out of the 2D plane/,
    );
  });
});

describe("solvePayload of a 2D model", () => {
  test("sends a plane model, which the route takes to the plane solve", () => {
    const payload = solvePayload(source);
    expect(payload.kind).toBe("plane");
    expect(Object.keys(payload).sort()).toEqual([
      "acceleration",
      "contacts",
      "couplings",
      "generalContact",
      "kind",
      "largeDeformation",
      "materials",
      "plane",
      "properties",
      "solverMethod",
      "temperature",
      "tieGroups",
    ]);
    expect(routeSolve(payload).path).toBe("plane");
  });

  test("a body made 2D after a volume mesh refuses the request", () => {
    expect(() =>
      solvePayload({
        ...source,
        elements: [
          { id: 0, type: "CTETRA", nodeIds: [0, 1, 2, 3], propertyId: 1 },
        ],
        planeMesh: null,
      }),
    ).toThrow(
      "The mesh is a 3D mesh, but Body 1 is 2D now. Mesh again to solve it in its plane.",
    );
  });

  test("a 3D model's request is unchanged", () => {
    const payload = solvePayload({
      ...source,
      properties: [{ id: 1, materialId: 7, discretization: "solid" }],
      planeMesh: null,
    });
    if (payload.kind !== "volume") throw new Error("expected a 3D model");
    expect("plane" in payload).toBe(false);
    expect(payload.elements).toBe(source.elements);
  });
});

describe("topology optimization of a 2D model", () => {
  // The optimizer request of the 2D model: its store mesh, and the plane
  // solve's input, which the 2D design domain is optimized on (KOF-611).
  const request = (
    settings: Partial<TopOptPayload["settings"]>,
    extra: Partial<TopOptPayload> = {},
  ): TopOptPayload => ({
    nodes: source.nodes,
    elements: source.elements,
    materials: source.materials,
    properties: source.properties,
    constraints: source.constraints,
    loads: [],
    plane: planeSolveInput(source),
    settings: {
      objective: "min_compliance",
      constraints: { volumeFraction: 0.5 },
      filterRadius: "auto",
      maxIterations: 50,
      tolerance: 0.01,
      keepLoadsAndSupportsSolid: false,
      projection: false,
      ...settings,
    },
    ...extra,
  });

  test("takes the 2D design domain", () => {
    expect(routeTopOpt(request({}))).toBe("plane");
  });

  test("needs the plane solve's input", () => {
    expect(() => routeTopOpt({ ...request({}), plane: undefined })).toThrow(
      "the 2D model's plane input is missing",
    );
  });

  test("refuses the level-set method by name", () => {
    expect(() => routeTopOpt(request({ method: "level_set" }))).toThrow(
      "The level-set method optimizes solid models only.",
    );
  });

  test("refuses a stress limit by name", () => {
    expect(() =>
      routeTopOpt(
        request({ constraints: { volumeFraction: 0.5, maxStress: 100 } }),
      ),
    ).toThrow("A stress limit applies to solid models only.");
  });

  test("refuses a coupling as the 2D solve does", () => {
    expect(() =>
      routeTopOpt(
        request(
          {},
          {
            couplings: [
              {
                id: 1,
                name: "C",
                kind: "kinematic",
                faces: [],
                refPoint: [0, 0, 0],
                dofs: [0, 1, 2],
              } as unknown as NonNullable<TopOptPayload["couplings"]>[number],
            ],
          },
        ),
      ),
    ).toThrow("A 2D model is solved in its plane alone");
  });
});
