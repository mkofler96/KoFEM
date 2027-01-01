// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam bodies through the app's mesh and solve (KOF-552): the angle bracket
// split as examples/simulations/winkel.mjs's junction-regions splits it, both
// arms set to Beam, the corner solid. The engine finds each arm's axis and
// meshes its end face as the section (meshBeamBodies), Netgen meshes the
// shape, storedMesh keeps the corner's tetrahedra and puts beam elements on
// the arms' axes, and the coupled solve joins each arm to the corner's face.
// The top must move as the all-solid bracket's does: the dataset's
// fillet-refinement result, quadratic tetrahedra refined on the fillet.

import { beforeAll, describe, expect, test } from "bun:test";
import winkel from "../../../examples/simulations/winkel.mjs";
import {
  beamJoints,
  freeBeamEndFaceNodes,
  meshBeamBodies,
  withBeamSections,
} from "../../src/lib/beamBodies.ts";
import { storedMesh } from "../../src/lib/storedMesh.ts";
import {
  buildCoupledEngineInputs,
  coupledSupportOwners,
  mapMixedResult,
  mapMixedStress,
} from "../../src/lib/solve/coupled.ts";
import { meshMeanEdgeLength } from "../../src/lib/meshStatistics.ts";
import { solveCoupledInRust } from "../../src/lib/solve/coupledRust.ts";
import { routeSolve } from "../../src/lib/solve/route.ts";
import { nodeExtremes, plottedField } from "../../src/lib/resultField.ts";
import { fieldPeakLocation } from "../../src/lib/resultStatistics.ts";
import { beamSurfaceValues, beamSurfaces } from "../../src/lib/beamSurface.ts";
import { DEFAULT_AVERAGING } from "../../src/lib/resultAveraging.ts";
import { NETGEN_OPTIONS } from "../../src/lib/engineOptions.ts";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { faceWhere } from "../support/cad-faces.mjs";
import { loadEngine, loadFem } from "../support/wasm.mjs";

// examples/dataset/simulations/winkel/fillet-refinement/summary.json.
const ALL_SOLID_TOP = -0.6344635966353317;
// The push at the top (N), as winkel.mjs's load case.
const PUSH = 100;
const STEEL = {
  id: 1,
  name: "Steel",
  young: 210000,
  poisson: 0.3,
  density: 7.85e-9,
  law: "linearElastic",
};

const near = (a, b) => Math.abs(a - b) < 1e-6;
const silent = () => undefined;
const neverAsk = () => {
  throw new Error("the CG budget ran out — no continuation in this test");
};

// The split bracket: its bytes, tessellation and which body is which.
async function splitBracket() {
  const { recipe } = winkel["junction-regions"];
  const engine = await loadEngine();
  let bytes = new TextEncoder().encode(recipe.step());
  let tessellation = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
  for (const split of recipe.splits) {
    ({ bytes } = engine.split_geometry(
      JSON.stringify({
        mode: split.mode,
        origin: split.origin,
        normal: split.normal,
      }),
    ));
    tessellation = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
  }
  const faceIds = Array.from(tessellation.triangleFaceIds);
  const bodyIds = Array.from(tessellation.triangleBodyIds);
  // The CAD face where `where` holds, and its body.
  const faceAt = (where) => {
    const face = faceWhere(tessellation, where);
    return { face, body: bodyIds[faceIds.indexOf(face)] };
  };
  // The faces two bodies share: each body's faces, intersected.
  const facesOf = new Map();
  faceIds.forEach((face, t) => {
    const set = facesOf.get(bodyIds[t]) ?? new Set();
    set.add(face);
    facesOf.set(bodyIds[t], set);
  });
  const shared = (body) =>
    [...facesOf.get(body)].filter((face) =>
      [...facesOf].some(([other, set]) => other !== body && set.has(face)),
    );
  const clamp = faceAt((x) => near(x, 0));
  const top = faceAt((_x, y) => near(y, 100));
  const corner = faceAt((x, y) => near(x, 100) && y < 15 + 1e-6);
  return { engine, bytes, tessellation, clamp, top, corner, shared };
}

let bracket = null;
let beams = null;
let model = null;
let solved = null;

beforeAll(async () => {
  await loadFem();
  bracket = await splitBracket();
  const armBodies = [bracket.clamp.body, bracket.top.body];
  beams = meshBeamBodies(
    bracket.engine,
    armBodies.map((body) => ({ body, sharedFaces: bracket.shared(body) })),
  );

  // The app meshes in a fresh engine (runVolumeMesh resets the worker after
  // the section meshes ran Netgen).
  const mesher = await loadEngine();
  mesher.tessellate_step(bracket.bytes, TESSELLATION_OPTIONS);
  const solidSizes = [1, 2, 3].map((body) =>
    body === bracket.corner.body ? 2 : 5,
  );
  const dto = mesher.generate_fem_mesh(
    JSON.stringify({
      max_element_size: 5,
      min_element_size: 0.5,
      solid_max_sizes: solidSizes,
      ...NETGEN_OPTIONS,
    }),
  );
  const properties = [1, 2, 3].map((id) => ({
    id,
    materialId: 1,
    discretization: armBodies.includes(id) ? "beam" : "solid",
  }));
  const stored = storedMesh(
    dto,
    {
      properties,
      shellBodyIds: new Set(),
      beamBodies: [...beams].map(([body, beam]) => ({
        body,
        beam,
        maxSize: 5,
      })),
    },
    silent,
  );
  model = { ...stored, properties: stored.properties ?? properties };
}, 120_000);

describe("each arm of the split angle bracket set to Beam", () => {
  test("is a beam along its own centre line, between its end faces", () => {
    const bottom = beams.get(bracket.clamp.body);
    const upright = beams.get(bracket.top.body);
    // The bottom arm x ∈ [0, 85] on y = z = 5, the upright y ∈ [15, 100] on
    // x = 95, z = 5.
    expect(bottom.length).toBeCloseTo(85, 6);
    expect(upright.length).toBeCloseTo(85, 6);
    for (const point of [bottom.start, bottom.end])
      expect([point[1], point[2]]).toEqual([
        expect.closeTo(5, 6),
        expect.closeTo(5, 6),
      ]);
    for (const point of [upright.start, upright.end])
      expect([point[0], point[2]]).toEqual([
        expect.closeTo(95, 6),
        expect.closeTo(5, 6),
      ]);
    expect(new Set([bottom.startFace, bottom.endFace])).toContain(
      bracket.clamp.face,
    );
    expect(new Set([upright.startFace, upright.endFace])).toContain(
      bracket.top.face,
    );
  });

  test("has the square section's stiffness, from its end face", () => {
    const sections = withBeamSections(model.properties, [STEEL]);
    const section = sections.find((p) => p.id === bracket.clamp.body).beam;
    expect(section.area).toBeCloseTo(100, 6);
    expect(section.iy).toBeCloseTo(10_000 / 12, 3);
    expect(section.iz).toBeCloseTo(10_000 / 12, 3);
    // J = 0.1406·a⁴ for a square (Timoshenko & Goodier, Theory of
    // Elasticity, §109; a closed book).
    expect(section.torsionConstant / 1406).toBeCloseTo(1, 2);
  });

  test("keeps only the corner's tetrahedra and puts 17 beam elements on each arm", () => {
    const bodiesOf = (type) =>
      new Set(
        model.elements.filter((e) => e.type === type).map((e) => e.propertyId),
      );
    expect(bodiesOf("CTETRA")).toEqual(new Set([bracket.corner.body]));
    for (const arm of [bracket.clamp.body, bracket.top.body])
      expect(
        model.elements.filter(
          (e) => e.type === "CBEAM" && e.propertyId === arm,
        ),
      ).toHaveLength(17);
    // Nodes and elements stay numbered densely from 0.
    expect(model.nodes.map((n) => n.id)).toEqual(model.nodes.map((_, i) => i));
    expect(model.elements.map((e) => e.id)).toEqual(
      model.elements.map((_, i) => i),
    );
  });

  test("joins each arm's inner end to the corner's face, and leaves its outer end free", () => {
    const joints = beamJoints(model, model.properties);
    expect(joints).toHaveLength(2);
    for (const joint of joints)
      expect(joint.faceTriangles.length).toBeGreaterThan(1);
    const free = freeBeamEndFaceNodes(model, model.properties);
    expect(new Set(free.keys())).toEqual(
      new Set([bracket.clamp.face, bracket.top.face]),
    );
  });

  test("moves its top as the all-solid bracket does, within 2 %", async () => {
    const fem = await loadFem();
    const free = freeBeamEndFaceNodes(model, model.properties);
    const [clampNode] = free.get(bracket.clamp.face);
    const [topNode] = free.get(bracket.top.face);
    const payload = {
      kind: "volume",
      nodes: model.nodes,
      elements: model.elements,
      materials: [STEEL],
      properties: withBeamSections(model.properties, [STEEL]),
      constraints: [0, 1, 2].map((dof) => ({
        nodeId: clampNode,
        dof,
        prescribedValue: 0,
        group: 0,
      })),
      loads: [],
      surfaceLoads: [
        { type: "force", faces: [[topNode]], force: [-PUSH, 0, 0] },
      ],
      beamJoints: beamJoints(model, model.properties),
      elementOrder: 1,
      solverMethod: null,
      surfaceTriangles: model.surfaceTriangles,
      surfaceFaceIds: model.surfaceFaceIds,
    };
    expect(routeSolve(payload, 1).path).toBe("coupled");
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
    const mapped = {
      ...mapMixedResult(payload, inputs.model, result),
      stress: mapMixedStress(payload, result),
    };
    const top = mapped.displacements[3 * topNode];
    console.log(
      `top displacement along the load: beams ${top.toFixed(5)} mm, all solid ${ALL_SOLID_TOP.toFixed(5)} mm, ${model.elements.length} elements`,
    );
    expect(Math.abs(top / ALL_SOLID_TOP - 1)).toBeLessThan(0.02);
    solved = { payload, mapped };
  });

  test("plots a stress component on the corner and leaves the beam axes without a value", () => {
    const { payload, mapped } = solved;
    const field = plottedField(
      mapped,
      "Normal stress σxx",
      payload.nodes,
      payload.elements,
      payload.properties,
      "top",
      DEFAULT_AVERAGING,
    );
    payload.elements.forEach((element, e) => {
      const values = field.elementValues.subarray(
        field.offsets[e],
        field.offsets[e + 1],
      );
      for (const value of values)
        expect(Number.isFinite(value)).toBe(element.type !== "CBEAM");
    });
  });

  test("measures the refinement study's element size on the solid elements alone", () => {
    const solid = model.elements.filter((e) => e.type !== "CBEAM");
    expect(meshMeanEdgeLength(model.nodes, model.elements)).toBe(
      meshMeanEdgeLength(model.nodes, solid),
    );
  });

  test("finds the solid's von Mises peak, past the beam axes without a value", () => {
    const { payload, mapped } = solved;
    const field = plottedField(
      mapped,
      "Von Mises stress",
      payload.nodes,
      payload.elements,
      payload.properties,
      "top",
      DEFAULT_AVERAGING,
    );
    const peak = fieldPeakLocation(
      nodeExtremes(field, payload.nodes, payload.elements, "max"),
      payload.nodes,
      payload.elements,
      [],
      [],
      [],
    );
    const beamNodes = new Set(
      payload.elements
        .filter((e) => e.type === "CBEAM")
        .flatMap((e) => e.nodeIds),
    );
    expect(beamNodes.has(peak.nodeId)).toBe(false);
    expect(peak.value).toBeGreaterThan(0);
  });

  test("plots von Mises on the corner and leaves the beam axes without a value", () => {
    const { payload, mapped } = solved;
    const field = plottedField(
      mapped,
      "Von Mises stress",
      payload.nodes,
      payload.elements,
      payload.properties,
      "top",
      DEFAULT_AVERAGING,
    );
    payload.elements.forEach((element, e) => {
      const values = field.elementValues.subarray(
        field.offsets[e],
        field.offsets[e + 1],
      );
      for (const value of values)
        expect(Number.isFinite(value)).toBe(element.type !== "CBEAM");
    });
  });

  test("draws each arm as its own shape, moving with the beam and stressed by its section forces", () => {
    const { payload, mapped } = solved;
    const arms = beamSurfaces(mapped, {
      nodes: payload.nodes,
      elements: payload.elements,
      properties: payload.properties,
      materials: payload.materials,
    });
    expect(arms.map((arm) => arm.body).sort()).toEqual(
      [bracket.clamp.body, bracket.top.body].sort(),
    );
    const bottom = arms.find((arm) => arm.body === bracket.clamp.body);
    const upright = arms.find((arm) => arm.body === bracket.top.body);
    const vertices = (arm, where) =>
      Array.from({ length: arm.positions.length / 3 }, (_, v) => v).filter(
        (v) =>
          where(
            arm.positions[3 * v],
            arm.positions[3 * v + 1],
            arm.positions[3 * v + 2],
          ),
      );

    // The clamped end face does not move.
    const clamped = vertices(bottom, (x) => near(x, 0));
    expect(clamped.length).toBeGreaterThan(0);
    for (const v of clamped)
      for (let k = 0; k < 3; k++)
        expect(Math.abs(bottom.displacements[3 * v + k])).toBeLessThan(1e-9);

    // The loaded top face moves with the top end node, turned with it.
    const topNode = payload.nodes.findIndex(
      (n) => near(n.x, 95) && near(n.y, 100) && near(n.z, 5),
    );
    const topUx = mapped.displacements[3 * topNode];
    for (const v of vertices(upright, (_x, y) => near(y, 100)))
      expect(Math.abs(upright.displacements[3 * v] / topUx - 1)).toBeLessThan(
        0.01,
      );

    // At the clamp the 100 N push bends the bottom arm by M = 100 N · 95 mm
    // and compresses it: |σx| = M/W + F/A = 9500/(10³/6) + 100/100 = 58 MPa
    // at its extreme fibre.
    const vonMises = beamSurfaceValues(bottom, "Von Mises stress");
    const atClamp = Math.max(...clamped.map((v) => vonMises[v]));
    expect(atClamp / 58 - 1).toBeLessThan(0.02);
    expect(1 - atClamp / 58).toBeLessThan(0.02);
  });

  test("samples the stress across the section, down to the neutral axis on the side faces", () => {
    const { payload, mapped } = solved;
    const arms = beamSurfaces(mapped, {
      nodes: payload.nodes,
      elements: payload.elements,
      properties: payload.properties,
      materials: payload.materials,
    });
    const bottom = arms.find((arm) => arm.body === bracket.clamp.body);
    const vonMises = beamSurfaceValues(bottom, "Von Mises stress");
    // The side face z = 10 of the bottom arm, at mid-height y = 5: the
    // bending stress vanishes on the neutral axis, leaving the axial
    // F/A = 1 MPa.
    const middle = [];
    for (let v = 0; v < bottom.positions.length / 3; v++) {
      const [x, y, z] = bottom.positions.subarray(3 * v, 3 * v + 3);
      if (near(z, 10) && Math.abs(y - 5) < 0.5 && x > 10 && x < 75)
        middle.push(vonMises[v]);
    }
    expect(middle.length).toBeGreaterThan(0);
    for (const value of middle) expect(value).toBeLessThan(8);
  });
});
