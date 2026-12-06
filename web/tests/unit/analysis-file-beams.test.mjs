// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A meshed model with Beam bodies (KOF-552) travels in the analysis file: its
// beam elements as VTK lines, and each Beam body's axis and section mesh.
// A Beam body whose axis or section is malformed is refused, not solved.

import { beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import "../support/browser-globals.mjs";

const { parseAnalysisFile, serializeAnalysis } =
  await import("../../src/lib/analysisFile.ts");

const EXAMPLE = new URL(
  "../../../examples/gallery/site/cantilever-beam.vtu",
  import.meta.url,
);

const BEAM_BODY = {
  startFace: 4,
  endFace: 9,
  start: [0, 5, 5],
  end: [30, 5, 5],
  direction: [1, 0, 0],
  length: 30,
  sectionSize: 10,
  sectionVertices: [0, 0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10],
  sectionTriangles: [0, 1, 2, 0, 2, 3],
};

let withBeam = null;

beforeAll(() => {
  const analysis = parseAnalysisFile(readFileSync(EXAMPLE, "utf8"));
  const last = analysis.nodes.length;
  const body = Math.max(...analysis.properties.map((p) => p.id)) + 1;
  withBeam = {
    ...analysis,
    result: null,
    nodes: [
      ...analysis.nodes,
      { id: last, x: -30, y: 5, z: 5 },
      { id: last + 1, x: -15, y: 5, z: 5 },
    ],
    elements: [
      ...analysis.elements,
      {
        id: analysis.elements.length,
        type: "CBEAM",
        nodeIds: [last, last + 1],
        propertyId: body,
      },
    ],
    properties: [
      ...analysis.properties,
      {
        id: body,
        materialId: analysis.properties[0].materialId,
        discretization: "beam",
        beamBody: BEAM_BODY,
      },
    ],
  };
});

test("beam elements and a Beam body's axis and section round-trip", () => {
  const loaded = parseAnalysisFile(serializeAnalysis(withBeam));
  expect(loaded.elements.at(-1)).toEqual(withBeam.elements.at(-1));
  expect(loaded.properties.at(-1).beamBody).toEqual(BEAM_BODY);
});

test("the beam nodes' rotations round-trip with the result", () => {
  const count = withBeam.nodes.length;
  const rotations = new Float64Array(3 * count).fill(Number.NaN);
  rotations.set([0.001, -0.002, 0.003, 0.004, 0.005, -0.006], 3 * (count - 2));
  const solved = {
    ...withBeam,
    result: { displacements: new Float64Array(3 * count), rotations },
  };
  const loaded = parseAnalysisFile(serializeAnalysis(solved));
  expect(Array.from(loaded.result.rotations)).toEqual(Array.from(rotations));
});

test("a Beam body whose section mesh is malformed is refused", () => {
  const broken = {
    ...withBeam,
    properties: withBeam.properties.map((p) =>
      p.beamBody
        ? { ...p, beamBody: { ...BEAM_BODY, sectionTriangles: [0, 1] } }
        : p,
    ),
  };
  expect(() => parseAnalysisFile(serializeAnalysis(broken))).toThrow(
    /beam body/i,
  );
});
