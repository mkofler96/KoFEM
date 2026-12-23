// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the viewport draws of a Beam region before meshing (KOF-582): its axis
// between the end faces' centroids, as the engine found them, and the outline
// of its section face on the geometry's display tessellation.

import { expect, test } from "bun:test";
import {
  beamPreview,
  foundRegions,
  previewsOn,
  type BeamRegion,
} from "../../src/lib/beamPreview";
import type { StepTessellation } from "../../src/store/geometrySlice";

const region: BeamRegion = {
  recognised: true,
  body: 2,
  startFace: 7,
  endFace: 8,
  start: [0, 5, 5],
  end: [85, 5, 5],
  direction: [1, 0, 0],
  length: 85,
  sectionFace: 7,
  sectionArea: 100,
  sectionSize: 10,
  slenderness: 8.5,
};

// Face 7, the square x = 0, in two triangles; face 8, the square x = 85, in
// two more on its own vertices, as OCCT tessellates each face.
const surface: StepTessellation = {
  points: [
    [0, 0, 0],
    [0, 10, 0],
    [0, 10, 10],
    [0, 0, 10],
    [85, 0, 0],
    [85, 10, 0],
    [85, 10, 10],
    [85, 0, 10],
  ],
  triangles: [
    [0, 1, 2],
    [0, 2, 3],
    [4, 5, 6],
    [4, 6, 7],
  ],
  bodyIds: [2, 2, 2, 2],
  faceIds: [7, 7, 8, 8],
};

test("the axis runs between the end faces' centroids the engine found", () => {
  expect(beamPreview(region, surface).axis).toEqual([
    [0, 5, 5],
    [85, 5, 5],
  ]);
});

test("the section outline is the boundary of the section face alone", () => {
  const { section } = beamPreview(region, surface);
  // Four edges of the square, x = 0; the diagonal both triangles share is
  // inside the face.
  expect(section.length).toBe(4 * 2 * 3);
  for (let k = 0; k < section.length; k += 3) expect(section[k]).toBe(0);
  const corners = new Set<string>();
  for (let k = 0; k < section.length; k += 3)
    corners.add(`${section[k + 1]},${section[k + 2]}`);
  expect([...corners].sort()).toEqual(["0,0", "0,10", "10,0", "10,10"]);
});

test("a tessellation without face ids is refused with the reason", () => {
  const { faceIds: _, ...withoutFaces } = surface;
  expect(() => beamPreview(region, withoutFaces)).toThrow(
    "the geometry's display tessellation has no face ids",
  );
});

test("a section face the tessellation does not draw is refused with the reason", () => {
  expect(() => beamPreview({ ...region, sectionFace: 9 }, surface)).toThrow(
    "section face 9 has no triangles",
  );
});

// Regions found on one geometry are drawn on that geometry only: after an
// import or a split, the regions of the old one wait for their new check.
test("regions found on another geometry are not drawn", () => {
  const found = { surface, regions: [region], failures: [] };
  expect(previewsOn(found, surface).map((p) => p.region.body)).toEqual([2]);
  const next: StepTessellation = { ...surface, faceIds: [1, 1, 2, 2] };
  expect(previewsOn(found, next)).toEqual([]);
  expect(previewsOn(found, null)).toEqual([]);
});

// A refusal keeps its reason in the Geometry panel; a check that failed (the
// worker or the engine threw) is an error the viewport shows.
test("a failed check is kept as an error, a refusal is left to the panel", () => {
  const found = foundRegions(surface, [
    {
      body: 2,
      result: { status: "fulfilled", value: { kind: "beam", region } },
    },
    {
      body: 3,
      result: {
        status: "fulfilled",
        value: { kind: "refused", message: "not a beam" },
      },
    },
    {
      body: 4,
      result: { status: "rejected", reason: new Error("engine died") },
    },
  ]);
  expect(found.surface).toBe(surface);
  expect(found.regions.map((r) => r.body)).toEqual([2]);
  expect(found.failures).toEqual([{ body: 4, message: "engine died" }]);
});
