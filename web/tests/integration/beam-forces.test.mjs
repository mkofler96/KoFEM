// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The section-force diagram (KOF-552) through the browser module's
// beamForceDiagram, as the Results panel and the report call it: a beam
// bent at constant curvature κ about z (v = κx²/2, θz = κx) carries
// Mz = E·Iz·κ at every element end and no other section force
// (Euler–Bernoulli; Felippa, Introduction to Finite Element Methods, ch. 13,
// https://www.colorado.edu/engineering/CAS/courses.d/IFEM.d/).
// crates/kofem-fem/tests/beam_force_diagram.rs checks the numbers against
// the statics of a loaded cantilever.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const YOUNG = 210_000;
const POISSON = 0.3;
const SIDE = 10;
const LENGTH = 100;
const ELEMENTS = 4;
const CURVATURE = 1e-5;
// The mixed solve's tolerance (src/lib/solve/coupledRust.ts).
const SOLVE_TOLERANCE = 1e-10;

// The square end face at x = 0, centred on the axis y = z = 0, as two
// triangles.
const half = SIDE / 2;
const SECTION_VERTICES = new Float64Array([
  0,
  -half,
  -half,
  0,
  half,
  -half,
  0,
  half,
  half,
  0,
  -half,
  half,
]);
const SECTION_TRIANGLES = new Uint32Array([0, 1, 2, 0, 2, 3]);

function along(node) {
  return (LENGTH * node) / ELEMENTS;
}

function diagram(dofs) {
  const nodes = Array.from({ length: ELEMENTS + 1 }, (_, n) => n);
  const result = fem.beamForceDiagram(
    new Float64Array(nodes.flatMap((n) => [along(n), 0, 0])),
    SECTION_VERTICES,
    SECTION_TRIANGLES,
    YOUNG,
    POISSON,
    dofs,
    SOLVE_TOLERANCE,
  );
  try {
    return {
      stations: Array.from(result.stations),
      forces: Array.from(result.forces),
    };
  } finally {
    result.free();
  }
}

test("a beam at constant curvature carries E·I·κ at every element end, and nothing else", () => {
  const dofs = new Float64Array(
    Array.from({ length: ELEMENTS + 1 }, (_, n) => [
      0,
      (CURVATURE * along(n) ** 2) / 2,
      0,
      0,
      0,
      CURVATURE * along(n),
    ]).flat(),
  );
  const { stations, forces } = diagram(dofs);
  expect(stations).toEqual([0, 25, 50, 75, 100]);
  // Twelve per element: N, Vy, Vz, T, My, Mz at its start, then its end.
  expect(forces).toHaveLength(12 * ELEMENTS);
  const moment = (YOUNG * SIDE ** 4 * CURVATURE) / 12;
  for (let end = 0; end < 2 * ELEMENTS; end++) {
    const [axial, shearY, shearZ, torque, momentY, momentZ] = forces.slice(
      6 * end,
      6 * end + 6,
    );
    // Below the solve tolerance of the moment: zero, not rounding.
    expect([axial, shearY, shearZ, torque, momentY]).toEqual([0, 0, 0, 0, 0]);
    expect(momentZ / moment).toBeCloseTo(1, 9);
  }
});

test("displacements that are not six per axis node are refused with the count", () => {
  expect(() => diagram(new Float64Array(6))).toThrow(
    "6 displacements for 5 axis nodes",
  );
});

test("a solve tolerance outside 0 to 1 is refused", () => {
  expect(() =>
    fem.beamForceDiagram(
      new Float64Array([0, 0, 0, LENGTH, 0, 0]),
      SECTION_VERTICES,
      SECTION_TRIANGLES,
      YOUNG,
      POISSON,
      new Float64Array(12),
      0,
    ),
  ).toThrow("solve tolerance");
});
