// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A 2D model in a saved analysis file (KOF-522): the body's type, basis and
// thickness, the 2D mesh with its section edges, and the out-of-plane result
// come back as saved. A file saved before 2D existed opens as it did.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");

let cantilever = null;
beforeAll(() => {
  cantilever = readFileSync(
    new URL(
      "../../../examples/gallery/site/cantilever-beam.vtu",
      import.meta.url,
    ),
    "utf8",
  );
});

const FRAME = {
  origin: [0, 0, 5],
  u: [1, 0, 0],
  v: [0, 1, 0],
  normal: [0, 0, 1],
};

// The cantilever's file state, made into the 2D rectangle of plane-bodies.
function planeModel() {
  const state = parseAnalysisFile(cantilever);
  state.nodes = [
    { id: 0, x: 0, y: 0, z: 5 },
    { id: 1, x: 2, y: 0, z: 5 },
    { id: 2, x: 2, y: 1, z: 5 },
    { id: 3, x: 0, y: 1, z: 5 },
  ];
  state.elements = [
    { id: 0, type: "CPLANE3", nodeIds: [0, 1, 2], propertyId: 1 },
    { id: 1, type: "CPLANE3", nodeIds: [0, 2, 3], propertyId: 1 },
  ];
  state.properties = [
    {
      id: 1,
      materialId: state.materials[0].id,
      discretization: "planeStrain",
      planeBasis: { basis: { kind: "face", face: 7 }, frame: FRAME, depth: 5 },
      planeThickness: "40",
    },
  ];
  state.bcGroups = [];
  state.loadGroups = [];
  state.surfaceTriangles = [
    [0, 1, 2],
    [0, 2, 3],
  ];
  state.surfaceFaceIds = [7, 7];
  state.planeMesh = {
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
  };
  state.result = null;
  return state;
}

describe("a 2D model in an analysis file", () => {
  test("its body, mesh and section come back as saved", () => {
    const saved = planeModel();
    const opened = parseAnalysisFile(serializeAnalysis(saved));
    expect(opened.properties).toEqual(saved.properties);
    expect(opened.elements).toEqual(saved.elements);
    expect(opened.planeMesh).toEqual(saved.planeMesh);
  });

  test("its out-of-plane result comes back with the idealisation", () => {
    const saved = planeModel();
    const outOfPlane = Float64Array.from([1, 2, 3, 4, 5, 6]);
    saved.result = {
      displacements: new Float64Array(12),
      vonMises: new Float64Array(2),
      plane: { idealisation: "plane_strain", order: 1, outOfPlane },
    };
    const opened = parseAnalysisFile(serializeAnalysis(saved));
    expect(opened.result.plane.idealisation).toBe("plane_strain");
    expect([...opened.result.plane.outOfPlane]).toEqual([...outOfPlane]);
  });

  // The plot reads quadratic triangles by the mean, linear ones by patch
  // recovery (KOF-635): a result opens with the order it was solved at.
  test("its result comes back with the order it was solved at", () => {
    for (const order of [1, 2]) {
      const saved = planeModel();
      saved.elementOrder = order;
      saved.result = {
        displacements: new Float64Array(12),
        vonMises: new Float64Array(2),
        plane: {
          idealisation: "plane_stress",
          order,
          outOfPlane: new Float64Array(6),
        },
      };
      const opened = parseAnalysisFile(serializeAnalysis(saved));
      expect(opened.result.plane.order).toBe(order);
    }
  });

  test("saving again gives the same file", () => {
    const text = serializeAnalysis(planeModel());
    expect(serializeAnalysis(parseAnalysisFile(text))).toBe(text);
  });

  // Before KOF-635 a quadratic 2D triangle was straight-sided: a mesh saved
  // then has no curve points, and opens as it was solved.
  test("a 2D mesh saved without curve points opens with straight-sided triangles", () => {
    const saved = planeModel();
    delete saved.planeMesh.edgeMidpoints;
    const opened = parseAnalysisFile(serializeAnalysis(saved));
    expect(opened.planeMesh.edgeMidpoints).toEqual([]);
  });

  test("a curve point that is not a vertex pair and a point is refused", () => {
    const saved = planeModel();
    saved.planeMesh.edgeMidpoints = [{ a: 0, b: 1, point: [1, 5] }];
    expect(() => parseAnalysisFile(serializeAnalysis(saved))).toThrow();
  });

  test("a 2D mesh of a body that is not 2D is refused", () => {
    const saved = planeModel();
    saved.properties[0] = { id: 1, materialId: saved.materials[0].id };
    expect(() => parseAnalysisFile(serializeAnalysis(saved))).toThrow(
      /2D mesh of body 1/,
    );
  });
});

test("a file saved before 2D existed opens unchanged, with no 2D mesh", () => {
  const opened = parseAnalysisFile(cantilever);
  expect(opened.planeMesh).toBeNull();
  expect(serializeAnalysis(opened)).toBe(
    serializeAnalysis(parseAnalysisFile(serializeAnalysis(opened))),
  );
  expect(serializeAnalysis(opened)).not.toContain("planeMesh");
});
