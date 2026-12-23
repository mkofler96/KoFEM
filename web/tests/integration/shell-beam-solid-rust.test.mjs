// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shells, beams and quadratic tetrahedra in one Rust MixedModel: a solid bar
// clamped at x = 0, a beam from its free face to a shell end plate, each beam
// end joined by a distributing coupling over the face it meets — how a screw
// joins a sheet to a solid part. The physics is checked in Rust
// (crates/kofem-fem/tests/shell_beam_solid.rs); here, that the browser binding
// takes the element order, the shells and the beams together, solves them and
// returns the solution per node and the clamp's reaction.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const KUHN = [
  [0, 1, 3, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 6, 4, 7],
  [0, 4, 5, 7],
  [0, 5, 1, 7],
];
const YOUNG = 210_000;
const POISSON = 0.3;
const SIDE = 10;
const CELLS = 4;
const BEAM = { from: SIDE, to: 40, elements: 6 };
const PLATE = { size: 20, cells: 5, thickness: 4 };
// A round section of diameter 8 mm: A, I = A·r²/4, J = 2·I, shear areas 0.9·A.
const RADIUS = 4;
const AREA = Math.PI * RADIUS ** 2;
const INERTIA = (AREA * RADIUS ** 2) / 4;
const DISTRIBUTING_SURFACE = 4;
const FORCE = 1000;

function model() {
  const vertices = [];
  const add = (x, y, z) => vertices.push(x, y, z) / 3 - 1;
  const step = SIDE / CELLS;
  const bar = (i, j, k) => i + (CELLS + 1) * (j + (CELLS + 1) * k);
  for (let k = 0; k <= CELLS; k++)
    for (let j = 0; j <= CELLS; j++)
      for (let i = 0; i <= CELLS; i++) add(i * step, j * step, k * step);
  const tets = [];
  for (let k = 0; k < CELLS; k++)
    for (let j = 0; j < CELLS; j++)
      for (let i = 0; i < CELLS; i++)
        for (const tet of KUHN)
          for (const bits of tet)
            tets.push(
              bar(i + (bits & 1), j + ((bits >> 1) & 1), k + (bits >> 2)),
            );
  const face = (i) => {
    const nodes = [];
    for (let k = 0; k <= CELLS; k++)
      for (let j = 0; j <= CELLS; j++) nodes.push(bar(i, j, k));
    return nodes;
  };
  const beam = [];
  for (let e = 0; e <= BEAM.elements; e++)
    beam.push(
      add(
        BEAM.from + ((BEAM.to - BEAM.from) * e) / BEAM.elements,
        SIDE / 2,
        SIDE / 2,
      ),
    );
  const plate = [];
  const pitch = PLATE.size / PLATE.cells;
  for (let i = 0; i <= PLATE.cells; i++)
    for (let j = 0; j <= PLATE.cells; j++)
      plate.push(
        add(
          BEAM.to,
          SIDE / 2 - PLATE.size / 2 + i * pitch,
          SIDE / 2 - PLATE.size / 2 + j * pitch,
        ),
      );
  const at = (i, j) => plate[i * (PLATE.cells + 1) + j];
  const triangles = [];
  for (let i = 0; i < PLATE.cells; i++)
    for (let j = 0; j < PLATE.cells; j++)
      triangles.push(
        at(i, j),
        at(i + 1, j),
        at(i + 1, j + 1),
        at(i, j),
        at(i + 1, j + 1),
        at(i, j + 1),
      );
  return {
    vertices,
    tets,
    triangles,
    clamped: face(0),
    barEnd: face(CELLS),
    beam,
    plate,
  };
}

test("a beam joins a shell plate to quadratic tets, and the clamp holds the plate's pull", () => {
  const parts = model();
  const facets = parts.triangles.length / 3;
  const mixed = new fem.MixedModel(
    Float64Array.from(parts.vertices),
    Uint32Array.from(parts.tets),
    new Uint32Array(parts.tets.length / 4),
    Float64Array.from([YOUNG, POISSON]),
    Uint32Array.from(parts.triangles),
    new Float64Array(facets).fill(PLATE.thickness),
    new Uint32Array(facets),
    Float64Array.from([YOUNG, POISSON]),
    2,
  );
  const couplings = new fem.Couplings(
    Uint32Array.from([parts.beam[0], parts.beam.at(-1)]),
    Uint32Array.from([
      0,
      parts.barEnd.length,
      parts.barEnd.length + parts.plate.length,
    ]),
    Uint32Array.from([...parts.barEnd, ...parts.plate]),
    Int32Array.from([DISTRIBUTING_SURFACE, DISTRIBUTING_SURFACE]),
    new Uint32Array(2),
    new Float64Array(0),
    1,
  );
  let solution = null;
  try {
    const vertexCount = parts.vertices.length / 3;
    expect(mixed.vertexCount).toBe(vertexCount);
    // One node per edge of the quadratic tets, after the vertices: edge k
    // is node vertexCount + k, at the midpoint of its two ends.
    expect(mixed.nodeCount).toBeGreaterThan(vertexCount);
    const ends = mixed.edgeEnds();
    expect(ends.length).toBe(2 * (mixed.nodeCount - vertexCount));
    const at = mixed.nodeCoordinates();
    for (let k = 0; k < ends.length / 2; k++)
      for (let c = 0; c < 3; c++)
        expect(at[3 * (vertexCount + k) + c]).toBeCloseTo(
          (at[3 * ends[2 * k] + c] + at[3 * ends[2 * k + 1] + c]) / 2,
          12,
        );
    expect(mixed.dofCount).toBe(6 * mixed.nodeCount);
    const elements = parts.beam
      .slice(1)
      .flatMap((node, e) => [parts.beam[e], node]);
    mixed.addBeams(
      Uint32Array.from(elements),
      Float64Array.from(
        Array.from({ length: BEAM.elements }, () => [0, 1, 0]).flat(),
      ),
      Float64Array.from([
        AREA,
        INERTIA,
        INERTIA,
        0,
        2 * INERTIA,
        0.9 * AREA,
        0.9 * AREA,
      ]),
      new Uint32Array(BEAM.elements),
      new Uint32Array(BEAM.elements),
      Float64Array.from([YOUNG, POISSON]),
    );
    mixed.assemble();
    const fixed = parts.clamped.flatMap((node) => [
      6 * node,
      6 * node + 1,
      6 * node + 2,
    ]);
    const forces = new Float64Array(mixed.dofCount);
    for (const node of parts.plate)
      forces[6 * node] = FORCE / parts.plate.length;
    const run = mixed.startSolve(
      couplings,
      Uint32Array.from(fixed),
      new Float64Array(fixed.length),
      forces,
      1e-12,
      "amg",
    );
    while (!run.advance(200));
    solution = run.finish();
    const dofs = solution.displacements;
    expect(dofs.length).toBe(mixed.dofCount);
    const stretch = dofs[6 * parts.beam.at(-1)] - dofs[6 * parts.beam[0]];
    const expected = (FORCE * (BEAM.to - BEAM.from)) / (YOUNG * AREA);
    expect(Math.abs(stretch / expected - 1)).toBeLessThan(1e-6);

    // Owners six per vertex: the clamp is support 0.
    const owners = new Int32Array(6 * vertexCount).fill(-1);
    for (const node of parts.clamped)
      for (let c = 0; c < 3; c++) owners[6 * node + c] = 0;
    const reactions = mixed.supportReactions(solution, forces, owners, 1);
    expect(reactions[0] / FORCE + 1).toBeCloseTo(0, 6);
    expect(Math.abs(reactions[1]) / FORCE).toBeLessThan(1e-6);
    expect(Math.abs(reactions[2]) / FORCE).toBeLessThan(1e-6);

    // The residual before the coupling reduction, six per vertex with the
    // edge nodes folded on: at the bar's free face it is what the beam's
    // coupling pulls it by, the plate's whole pull.
    const residual = mixed.nodalResiduals(solution, forces);
    expect(residual.length).toBe(6 * vertexCount);
    const pull = [0, 1, 2].map((c) =>
      parts.barEnd.reduce((sum, node) => sum + residual[6 * node + c], 0),
    );
    expect(pull[0] / FORCE - 1).toBeCloseTo(0, 6);
    expect(Math.abs(pull[1]) / FORCE).toBeLessThan(1e-6);
    expect(Math.abs(pull[2]) / FORCE).toBeLessThan(1e-6);
  } finally {
    solution?.free();
    couplings.free();
    mixed.free();
  }
});

test("the Rust mixed model refuses an element order other than 1 or 2", () => {
  const parts = model();
  expect(
    () =>
      new fem.MixedModel(
        Float64Array.from(parts.vertices),
        Uint32Array.from(parts.tets),
        new Uint32Array(parts.tets.length / 4),
        Float64Array.from([YOUNG, POISSON]),
        new Uint32Array(0),
        new Float64Array(0),
        new Uint32Array(0),
        new Float64Array(0),
        3,
      ),
  ).toThrow(/element order 3/);
});
