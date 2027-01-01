// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A thin-walled tube with its middle set to Beam, through the app's split,
// mesh and solve: the joints must not be softer than the tube. 50 × 50 × 3 mm
// steel, 450 mm long, split at 150 and 300 mm, clamped at x = 0 and twisted at
// the other end. Between x = 75 and 375, one and a half widths from the ends
// and from both joints, the tube twists by T·L/(G·J), whatever is a beam.
// The physics is checked in Rust (crates/kofem-fem/tests/beam_joint_section.rs);
// here, that the app asks for that joint.

import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import {
  beamJoints,
  meshBeamBodies,
  withBeamSections,
} from "../../src/lib/beamBodies.ts";
import { storedMesh } from "../../src/lib/storedMesh.ts";
import {
  buildCoupledEngineInputs,
  coupledSupportOwners,
  mapMixedResult,
} from "../../src/lib/solve/coupled.ts";
import { solveCoupledInRust } from "../../src/lib/solve/coupledRust.ts";
import { NETGEN_OPTIONS } from "../../src/lib/engineOptions.ts";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { faceWhere } from "../support/cad-faces.mjs";
import { loadEngine, loadFem } from "../support/wasm.mjs";

const STEEL = {
  id: 1,
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  law: "linearElastic",
};
const TORQUE = 1e6;
const near = (a, b) => Math.abs(a - b) < 1e-6;
const silent = () => undefined;
const neverAsk = () => {
  throw new Error("the CG budget ran out — no continuation in this test");
};

test("a thin tube with a beam in its middle twists as the tube does, within 1 %", async () => {
  const fem = await loadFem();
  const engine = await loadEngine();
  let bytes = readFileSync(
    new URL("../../../test_files/square_tube_thin.step", import.meta.url),
  );
  let shape = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
  for (const x of [150, 300]) {
    ({ bytes } = engine.split_geometry(
      JSON.stringify({ mode: "bodies", origin: [x, 0, 0], normal: [1, 0, 0] }),
    ));
    shape = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
  }
  const faceIds = Array.from(shape.triangleFaceIds);
  const bodyOf = (face) => shape.triangleBodyIds[faceIds.indexOf(face)];
  const at = (x) => faceWhere(shape, (point) => near(point, x));
  const middle = [1, 2, 3].find(
    (body) => body !== bodyOf(at(0)) && body !== bodyOf(at(450)),
  );
  const beams = meshBeamBodies(engine, [
    { body: middle, sharedFaces: [at(150), at(300)] },
  ]);

  const mesher = await loadEngine();
  mesher.tessellate_step(bytes, TESSELLATION_OPTIONS);
  const dto = mesher.generate_fem_mesh(
    JSON.stringify({
      max_element_size: 8,
      min_element_size: 0.5,
      solid_max_sizes: [8, 8, 8],
      ...NETGEN_OPTIONS,
    }),
  );
  const properties = [1, 2, 3].map((id) => ({
    id,
    materialId: 1,
    discretization: id === middle ? "beam" : "solid",
  }));
  const stored = storedMesh(
    dto,
    {
      properties,
      shellBodyIds: new Set(),
      beamBodies: [...beams].map(([body, beam]) => ({
        body,
        beam,
        maxSize: 15,
      })),
    },
    silent,
  );
  const withSections = withBeamSections(stored.properties, [STEEL]);
  const facesAt = (face) =>
    stored.surfaceTriangles.filter((_, k) => stored.surfaceFaceIds[k] === face);
  const payload = {
    kind: "volume",
    nodes: stored.nodes,
    elements: stored.elements,
    materials: [STEEL],
    properties: withSections,
    constraints: [...new Set(facesAt(at(0)).flat())].flatMap((nodeId) =>
      [0, 1, 2].map((dof) => ({ nodeId, dof, prescribedValue: 0, group: 0 })),
    ),
    loads: [],
    surfaceLoads: [
      { type: "moment", faces: facesAt(at(450)), moment: [TORQUE, 0, 0] },
    ],
    beamJoints: beamJoints(stored, stored.properties),
    elementOrder: 2,
    solverMethod: null,
    surfaceTriangles: stored.surfaceTriangles,
    surfaceFaceIds: stored.surfaceFaceIds,
  };
  expect(payload.beamJoints).toHaveLength(2);
  const inputs = buildCoupledEngineInputs(payload, silent);
  const result = await solveCoupledInRust(
    fem,
    inputs,
    "amg",
    undefined,
    neverAsk,
    silent,
    coupledSupportOwners(payload, inputs.model),
  );
  const { displacements } = mapMixedResult(payload, inputs.model, result);

  // How far the tube has turned about its axis near x, as the least-squares
  // rotation of its nodes there, and their mean x.
  const turned = (x) => {
    let [spin, inertia, along, count] = [0, 0, 0, 0];
    payload.nodes.forEach((node, n) => {
      if (Math.abs(node.x - x) > 8 || Math.hypot(node.y, node.z) < 1) return;
      const [, v, w] = displacements.subarray(3 * n, 3 * n + 3);
      spin += node.y * w - node.z * v;
      inertia += node.y ** 2 + node.z ** 2;
      along += node.x;
      count++;
    });
    return { angle: spin / inertia, x: along / count };
  };
  const [from, to] = [turned(75), turned(375)];
  const { beam } = withSections.find((p) => p.id === middle);
  const shear = STEEL.young / (2 * (1 + STEEL.poisson));
  const expected = (TORQUE * (to.x - from.x)) / (shear * beam.torsionConstant);
  const ratio = (to.angle - from.angle) / expected;
  expect(ratio).toBeGreaterThan(0.99);
  expect(ratio).toBeLessThan(1.01);
});
