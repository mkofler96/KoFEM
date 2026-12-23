// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The support and load card numbers (KOF-494) from the engine's CAD face areas
// (cad_face_properties, KOF-493, the status bar's figures) through the Rust
// module's selectedArea and load summaries, as the cards call them.

import { beforeAll, describe, expect, test } from "bun:test";
import { plateWithHoleStep } from "../../../examples/gallery/step-prism.mjs";
import { decodeCadFaceProperties } from "../../src/lib/cadFaceProperties.ts";
import { groupArea, loadFigures } from "../../src/lib/groupSummary.ts";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine, loadFem } from "../support/wasm.mjs";

// Plate with a Ø3.2 hole (step-prism.mjs): faces 5 the hole, 6 z = 0, 7 z = t.
const radius = 1.6;
const half = 10;
const thickness = 4;
const plateArea = 4 * half * half - Math.PI * radius * radius;
const holeArea = 2 * Math.PI * radius * thickness;

let cadFaces = [];
beforeAll(async () => {
  await loadFem();
  const engine = await loadEngine();
  engine.tessellate_step(
    new TextEncoder().encode(
      plateWithHoleStep(radius, half, thickness, "Plate with a hole"),
    ),
    TESSELLATION_OPTIONS,
  );
  cadFaces = decodeCadFaceProperties(engine.cad_face_properties());
});

const entry = (id, cadFaceId, geometry = "face") => ({
  id,
  label: `Face ${id}`,
  nodeIds: [id],
  geometry,
  ...(cadFaceId === undefined ? {} : { cadFaceId }),
});

function expectClose(value, expected) {
  expect(Math.abs(value - expected) / Math.abs(expected)).toBeLessThan(1e-9);
}

describe("groupArea", () => {
  test("is the status bar's area of the picked face", () => {
    const area = groupArea([entry(1, 7)], cadFaces, null);
    expect(area.state).toBe("measured");
    expectClose(area.area, cadFaces[6].area);
    expectClose(area.area, plateArea);
  });

  test("adds the faces of a group", () => {
    const area = groupArea([entry(1, 7), entry(2, 5)], cadFaces, null);
    expectClose(area.area, plateArea + holeArea);
    expect(area.repeated).toEqual([]);
  });

  test("counts a face picked twice once and names it", () => {
    const area = groupArea(
      [entry(1, 5), entry(2, 7), entry(3, 5)],
      cadFaces,
      null,
    );
    expectClose(area.area, plateArea + holeArea);
    expect(area.repeated).toEqual([5]);
  });

  test("is not measured without geometry, nor on a point", () => {
    expect(groupArea([entry(1, 7)], null, null)).toEqual({
      state: "noGeometry",
    });
    expect(groupArea([entry(1, 7, "point")], cadFaces, null)).toEqual({
      state: "unmeasured",
    });
  });

  test("is empty without a selection", () => {
    expect(groupArea([], cadFaces, null)).toEqual({ state: "empty" });
  });
});

describe("loadFigures", () => {
  const group = (fields) => ({
    id: 1,
    name: "Load 1",
    dof: 0,
    totalForce: 0,
    faces: [entry(1, 7)],
    ...fields,
  });

  test("a force: its magnitude, spread over the faces' area", () => {
    const figures = loadFigures(
      group({ kind: "force", components: [0, 0, -100] }),
      cadFaces,
      [],
      null,
    );
    expect(figures.kind).toBe("force");
    expect(figures.axes).toBe(1);
    expectClose(figures.value.total, 100);
    expectClose(figures.value.meanTraction, 100 / plateArea);
  });

  test("a pressure: pressure times the area", () => {
    const figures = loadFigures(
      group({
        kind: "pressure",
        totalForce: 2,
        faces: [entry(1, 6), entry(2, 7)],
      }),
      cadFaces,
      [],
      null,
    );
    expectClose(figures.value.total, 2 * 2 * plateArea);
    expect(figures.value.pressure).toBe(2);
  });

  test("a legacy single-axis force reads its dof and total", () => {
    const figures = loadFigures(
      group({ dof: 1, totalForce: -50 }),
      cadFaces,
      [],
      null,
    );
    expectClose(figures.value.total, 50);
  });

  test("a moment is applied once per face selection, as the solve applies it", () => {
    const figures = loadFigures(
      group({
        kind: "moment",
        components: [0, 0, 1000],
        faces: [entry(1, 6), entry(2, 7)],
      }),
      cadFaces,
      [],
      null,
    );
    expect(figures.value).toEqual({ each: 1000, applied: 2, total: 2000 });
  });

  test("a moment's point selections share it once, like the solve's", () => {
    const figures = loadFigures(
      group({
        kind: "moment",
        components: [0, 0, 1000],
        faces: [entry(1, undefined, "point"), entry(2, undefined, "point")],
      }),
      cadFaces,
      [],
      null,
    );
    expect(figures.value).toEqual({ each: 1000, applied: 1, total: 1000 });
  });

  test("a coupling's reference point is a point selection", () => {
    const refPoint = { ...entry(1, undefined), nodeIds: [99] };
    delete refPoint.geometry;
    const figures = loadFigures(
      group({ kind: "moment", components: [500, 0, 0], faces: [refPoint] }),
      cadFaces,
      [{ refNodeId: 99 }],
      null,
    );
    expect(figures.value).toEqual({ each: 500, applied: 1, total: 500 });
  });

  test("a group without faces has nothing to apply its value to", () => {
    const figures = loadFigures(
      group({ kind: "moment", components: [0, 0, 1000], faces: [] }),
      cadFaces,
      [],
      null,
    );
    expect(figures.area).toEqual({ state: "empty" });
    expect(figures.value).toBeNull();
  });

  test("a zero force has no value, not 0 N", () => {
    const figures = loadFigures(
      group({ kind: "force", components: [0, 0, 0] }),
      cadFaces,
      [],
      null,
    );
    expect(figures.value).toBeNull();
  });
});

// KOF-523: a group on a 2D body acts on the section's edges (lib/planeCards),
// measured by the Rust module's sectionEdgeLength, and a load is spread over
// edge length × thickness, as the plane solve spreads it.
describe("a group on a 2D body", () => {
  // A 2 × 1 mm rectangle on the top face 7 of a 5 mm plate; the x = 2 side
  // (face 2) meshed as two segments.
  const plane = {
    context: {
      section: {
        frame: {
          origin: [0, 0, 5],
          u: [1, 0, 0],
          v: [0, 1, 0],
          normal: [0, 0, 1],
        },
        edges: [
          { a: 0, b: 1, face: 1 },
          { a: 1, b: 4, face: 2 },
          { a: 4, b: 2, face: 2 },
          { a: 2, b: 3, face: 3 },
          { a: 3, b: 0, face: 4 },
        ],
      },
      thickness: 5,
    },
    nodes: [
      { id: 0, x: 0, y: 0, z: 5 },
      { id: 1, x: 2, y: 0, z: 5 },
      { id: 2, x: 2, y: 1, z: 5 },
      { id: 3, x: 0, y: 1, z: 5 },
      { id: 4, x: 2, y: 0.4, z: 5 },
    ],
  };

  test("its length is the section edges' on its faces, not a CAD area", () => {
    const area = groupArea([entry(1, 2), entry(2, 3)], cadFaces, plane);
    expect(area.state).toBe("edges");
    expectClose(area.length, 3);
    expect(area.thickness).toBe(5);
  });

  test("needs no CAD geometry: the 2D mesh is measured", () => {
    expect(groupArea([entry(1, 2)], null, plane).state).toBe("edges");
  });

  test("a force is spread over edge length × thickness", () => {
    const figures = loadFigures(
      {
        id: 1,
        name: "Pull",
        kind: "force",
        dof: 0,
        totalForce: 0,
        components: [10_000, 0, 0],
        faces: [entry(1, 2)],
      },
      null,
      [],
      plane,
    );
    expectClose(figures.value.total, 10_000);
    expectClose(figures.value.meanTraction, 10_000 / (1 * 5));
  });

  test("a pressure pushes with pressure × edge length × thickness", () => {
    const figures = loadFigures(
      {
        id: 1,
        name: "Push",
        kind: "pressure",
        dof: 0,
        totalForce: 2,
        faces: [entry(1, 1)],
      },
      null,
      [],
      plane,
    );
    expectClose(figures.value.total, 2 * 2 * 5);
  });

  test("before the 2D mesh, and on a face off the section, nothing is measured", () => {
    const unmeshed = {
      ...plane,
      context: {
        ...plane.context,
        section: { ...plane.context.section, edges: null },
      },
    };
    expect(groupArea([entry(1, 2)], cadFaces, unmeshed)).toEqual({
      state: "unmeshed",
    });
    expect(groupArea([entry(1, 7)], cadFaces, plane)).toEqual({
      state: "noEdge",
    });
  });

  test("a 2D model without a usable plane is not measured as 3D", () => {
    const noPlane = { ...plane, context: { section: null, thickness: null } };
    expect(groupArea([entry(1, 7)], cadFaces, noPlane)).toEqual({
      state: "noPlane",
    });
  });
});
