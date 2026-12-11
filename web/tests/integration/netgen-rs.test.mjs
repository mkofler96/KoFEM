// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Meshing with netgen-rs behind the dev-only netgenRs flag (KOF-612), through
// the app's own wrapper (src/lib/netgenRs.ts), the engine and the netgen-rs
// module. netgen-rs reads the STEP file itself; its faces must carry the face
// numbers OCCT gives the same part, which every support and load is
// keyed on. The check is C++ Netgen's mesh of the same part: per OCCT
// face, both meshes cover the same area.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  NETGEN_OPTIONS,
  TESSELLATION_OPTIONS,
} from "../../src/lib/engineOptions";
import { meshWithNetgenRs } from "../../src/lib/netgenRs";
import { loadEngine, loadNetgenRs } from "../support/wasm.mjs";

const testFile = (name) =>
  new Uint8Array(
    readFileSync(new URL(`../../../test_files/${name}`, import.meta.url)),
  );

// A tube along z, radii 20 and 14, 60 long: faces #17 (outer), #105 (top),
// #140 (bottom), #170 (inner).
const TUBE = testFile("tube.stp");

async function engineWith(bytes, format = "step") {
  const engine = await loadEngine();
  engine.tessellate_step(
    bytes,
    JSON.stringify({ ...TESSELLATION_OPTIONS, format }),
  );
  return engine;
}

function cppMesh(engine, maxSize, minSize) {
  const mesh = engine.generate_fem_mesh(
    JSON.stringify({
      max_element_size: maxSize,
      min_element_size: minSize,
      ...NETGEN_OPTIONS,
    }),
  );
  if ("overlaps" in mesh) throw new Error("C++ Netgen reported overlaps");
  return mesh;
}

function point(vertices, node) {
  return [vertices[3 * node], vertices[3 * node + 1], vertices[3 * node + 2]];
}

const sub = (lhs, rhs) => [0, 1, 2].map((axis) => lhs[axis] - rhs[axis]);
const cross = (lhs, rhs) => [
  lhs[1] * rhs[2] - lhs[2] * rhs[1],
  lhs[2] * rhs[0] - lhs[0] * rhs[2],
  lhs[0] * rhs[1] - lhs[1] * rhs[0],
];
const dot = (lhs, rhs) => lhs[0] * rhs[0] + lhs[1] * rhs[1] + lhs[2] * rhs[2];

function corners(vertices, nodes, element, count) {
  return Array.from({ length: count }, (_, corner) =>
    point(vertices, nodes[count * element + corner]),
  );
}

function areaByFace(mesh) {
  const areas = new Map();
  for (let tri = 0; tri < mesh.surfaceFaceIds.length; tri++) {
    const [origin, first, second] = corners(
      mesh.vertices,
      mesh.surfaceTriangles,
      tri,
      3,
    );
    const area =
      Math.hypot(...cross(sub(first, origin), sub(second, origin))) / 2;
    const face = mesh.surfaceFaceIds[tri];
    areas.set(face, (areas.get(face) ?? 0) + area);
  }
  return areas;
}

function signedVolumes(mesh) {
  const volumes = [];
  for (let tet = 0; tet < mesh.tetrahedra.length / 4; tet++) {
    const [origin, first, second, third] = corners(
      mesh.vertices,
      mesh.tetrahedra,
      tet,
      4,
    );
    volumes.push(
      dot(sub(first, origin), cross(sub(second, origin), sub(third, origin))) /
        6,
    );
  }
  return volumes;
}

describe("the engine names the STEP face of every face", () => {
  test("a valid STEP part's faces are its ADVANCED_FACEs", async () => {
    const engine = await engineWith(TUBE);
    const entities = Array.from(engine.face_step_entities());
    expect([...entities].sort((a, b) => a - b)).toEqual([17, 105, 140, 170]);
  });

  test("an IGES part's faces name none", async () => {
    const engine = await engineWith(testFile("cube_surfaces.igs"), "iges");
    const entities = Array.from(engine.face_step_entities());
    expect(entities.length).toBeGreaterThan(0);
    expect(entities.every((entity) => entity === 0)).toBe(true);
  });
});

// One solid each: a tube, a fin, an I-beam.
describe.each([
  ["tube.stp", 6],
  ["single_fin.step", 4],
  ["I_beam.step", 20],
])("netgen-rs meshes %s as C++ Netgen numbers its faces", (file, maxSize) => {
  const bytes = testFile(file);
  const minSize = maxSize / 10;

  test("every OCCT face covers the area C++ Netgen's mesh gives it", async () => {
    const netgen = await loadNetgenRs();
    const rust = meshWithNetgenRs(
      netgen,
      await engineWith(bytes),
      bytes,
      maxSize,
      minSize,
    );
    const cpp = cppMesh(await engineWith(bytes), maxSize, minSize);
    const rustAreas = areaByFace(rust);
    const cppAreas = areaByFace(cpp);
    expect([...rustAreas.keys()].sort((a, b) => a - b)).toEqual(
      [...cppAreas.keys()].sort((a, b) => a - b),
    );
    for (const [face, area] of cppAreas)
      expect(Math.abs((rustAreas.get(face) ?? 0) - area) / area).toBeLessThan(
        0.03,
      );
  });

  test("the tetrahedra fill the C++ volume with Netgen's orientation", async () => {
    const netgen = await loadNetgenRs();
    const rust = signedVolumes(
      meshWithNetgenRs(
        netgen,
        await engineWith(bytes),
        bytes,
        maxSize,
        minSize,
      ),
    );
    const cpp = signedVolumes(
      cppMesh(await engineWith(bytes), maxSize, minSize),
    );
    const sum = (volumes) => volumes.reduce((total, v) => total + v, 0);
    expect(Math.abs(sum(rust) - sum(cpp)) / Math.abs(sum(cpp))).toBeLessThan(
      0.01,
    );
    const cppSign = Math.sign(cpp[0]);
    expect(cpp.every((v) => Math.sign(v) === cppSign)).toBe(true);
    expect(rust.every((v) => Math.sign(v) === cppSign)).toBe(true);
  });
});

test("an assembly of two solids is refused, naming netgen-rs", async () => {
  const bytes = testFile("two_boxes.stp");
  const netgen = await loadNetgenRs();
  const engine = await engineWith(bytes);
  expect(() => meshWithNetgenRs(netgen, engine, bytes, 10, 1)).toThrow(
    /netgen-rs meshes parts of one solid only; this STEP file has 2/,
  );
});

// The cone tip's apex face, which C++ Netgen cannot mesh either (the app's
// "split cone tips" repair exists for it): netgen-rs says so and makes no mesh.
test("a face C++ Netgen cannot mesh either is refused", async () => {
  const bytes = testFile("cone_tip_bore.step");
  const netgen = await loadNetgenRs();
  const engine = await engineWith(bytes);
  expect(() => meshWithNetgenRs(netgen, engine, bytes, 4, 0.4)).toThrow(
    /netgen-rs could not mesh 1 faces of this part/,
  );
});
