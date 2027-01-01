// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The check for a beam that ends on a thin plate (KOF-684), on parts through
// the app's split and mesh: a 50 × 50 × 3 mm tube and a round one, each
// standing on a 120 × 120 mm plate. The rule itself is tested in
// crates/kofem-fem/tests/beam_on_plate.rs.

import { expect, test } from "bun:test";
import { meshBeamBodies } from "../../src/lib/beamBodies.ts";
import { storedMesh } from "../../src/lib/storedMesh.ts";
import { beamPlateFindings } from "../../src/lib/solve/beamPlate.ts";
import { NETGEN_OPTIONS } from "../../src/lib/engineOptions.ts";
import {
  arc,
  extrudedSpansStep,
  line,
} from "../../../examples/gallery/step-prism.mjs";
import { TESSELLATION_OPTIONS } from "../support/step-parts.mjs";
import { loadEngine, loadFem } from "../support/wasm.mjs";

const LENGTH = 250;
const near = (a, b) => Math.abs(a - b) < 1e-6;
const silent = () => undefined;

const square = (side) => {
  const half = side / 2;
  return [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ].map(line);
};
const clockwise = (loop) => [...loop].reverse();
const SQUARE_TUBE = {
  outer: square(50),
  holes: [clockwise(square(44))],
};
const circle = (radius, ccw) => [arc([radius, 0], [0, 0], ccw)];
const ROUND_TUBE = { outer: circle(25, true), holes: [circle(22, false)] };

// A tube on a plate `thickness` thick below z = 0; the first `stub` mm of the
// tube are solid, the rest up to 200 mm a beam, then solid again.
async function tubeOnPlate(tube, thickness, stub) {
  await loadFem();
  const engine = await loadEngine();
  let bytes = new TextEncoder().encode(
    extrudedSpansStep(
      [
        { profile: { outer: square(120), holes: [] }, from: -thickness, to: 0 },
        { profile: tube, from: 0, to: LENGTH },
      ],
      "tube-on-plate",
    ),
  );
  let shape = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
  for (const z of stub > 0 ? [stub, 200] : [200]) {
    ({ bytes } = engine.split_geometry(
      JSON.stringify({ mode: "bodies", origin: [0, 0, z], normal: [0, 0, 1] }),
    ));
    shape = engine.tessellate_step(bytes, TESSELLATION_OPTIONS);
  }
  const bodies = [...new Set(shape.triangleBodyIds)];
  const isMiddle = (region) =>
    region.recognised &&
    near(Math.min(region.start[2], region.end[2]), stub) &&
    near(Math.max(region.start[2], region.end[2]), 200);
  const regions = bodies.map((body) => engine.beam_region(body));
  const { body: middle, startFace, endFace } = regions.find(isMiddle);
  const beams = meshBeamBodies(engine, [
    { body: middle, sharedFaces: [startFace, endFace] },
  ]);
  const mesher = await loadEngine();
  mesher.tessellate_step(bytes, TESSELLATION_OPTIONS);
  const dto = mesher.generate_fem_mesh(
    JSON.stringify({
      max_element_size: 10,
      min_element_size: 0.5,
      solid_max_sizes: bodies.map(() => 10),
      ...NETGEN_OPTIONS,
    }),
  );
  const stored = storedMesh(
    dto,
    {
      properties: bodies.map((id) => ({
        id,
        materialId: 1,
        discretization: id === middle ? "beam" : "solid",
      })),
      shellBodyIds: new Set(),
      beamBodies: [...beams].map(([body, beam]) => ({
        body,
        beam,
        maxSize: 20,
      })),
    },
    silent,
  );
  return { middle, model: { ...stored, constraints: [] } };
}

for (const [name, tube] of [
  ["square", SQUARE_TUBE],
  ["round", ROUND_TUBE],
]) {
  test(`a ${name} tube on a 3 mm plate is found, and is put right by half a width of it kept solid`, async () => {
    const { middle, model } = await tubeOnPlate(tube, 3, 0);
    const [finding, ...others] = beamPlateFindings(model);
    expect(others).toEqual([]);
    expect(finding.bodyId).toBe(middle);
    expect(finding.thickness).toBeCloseTo(3, 6);
    expect(finding.keepSolid).toBeCloseTo(25, 3);

    // Held from behind along the beam, the plate cannot bend.
    const back = model.nodes.filter((node) => near(node.z, -3));
    const held = back.map(({ id }) => ({ nodeId: id, dof: 2 }));
    expect(beamPlateFindings({ ...model, constraints: held })).toEqual([]);

    const kept = await tubeOnPlate(tube, 3, finding.keepSolid);
    expect(beamPlateFindings(kept.model)).toEqual([]);
  });
}

test("a tube on a 30 mm plate is not found", async () => {
  const { model } = await tubeOnPlate(SQUARE_TUBE, 30, 0);
  expect(beamPlateFindings(model)).toEqual([]);
});
