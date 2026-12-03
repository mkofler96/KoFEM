// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The beam-only solve (crates/kofem-fem beam, KOF-549) through the browser
// module's BeamModel: a Timoshenko cantilever against F L³/(3EI) + F L/(κGA),
// and a beam free to spin about its axis, which must fail as the other
// paths' "not fully constrained" singular_matrix failure. The beam path has
// no C++ reference; crates/kofem-fem/tests/beam.rs checks it against theory.

import { beforeAll, expect, test } from "bun:test";
import { classifyFailure } from "../../src/lib/analytics.ts";
import {
  rustFailureClass,
  WorkerTaskError,
} from "../../src/lib/workerError.ts";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const YOUNG = 210_000;
const POISSON = 0.3;
const SIDE = 10;
const AREA = SIDE * SIDE;
const INERTIA = SIDE ** 4 / 12;
const SHEAR_AREA = (5 / 6) * AREA;
// Any positive torsion constant; the bending cases do not twist.
const TORSION = 0.1406 * SIDE ** 4;

// A cantilever along x of `count` elements, clamped at vertex 0.
function cantilever(length, count) {
  const vertices = [];
  const elements = [];
  for (let node = 0; node <= count; node++) {
    vertices.push((length * node) / count, 0, 0);
    if (node > 0) elements.push(node - 1, node);
  }
  return new fem.BeamModel(
    new Float64Array(vertices),
    new Uint32Array(elements),
    new Float64Array(Array.from({ length: count }, () => [0, 1, 0]).flat()),
    new Float64Array([
      AREA,
      INERTIA,
      INERTIA,
      0,
      TORSION,
      SHEAR_AREA,
      SHEAR_AREA,
    ]),
    new Uint32Array(count),
    new Uint32Array(count),
    new Float64Array([YOUNG, POISSON]),
  );
}

function solve(model, fixedDofs, forces) {
  model.assemble();
  const run = model.startSolve(
    new Uint32Array(fixedDofs),
    new Float64Array(fixedDofs.length),
    forces,
    1e-13,
  );
  while (!run.advance(100));
  return run.finish().displacements;
}

const CLAMP = [0, 1, 2, 3, 4, 5];

test("a Timoshenko cantilever's tip deflection is exact on one and ten elements", () => {
  const [length, force] = [100, 100];
  const shearModulus = YOUNG / (2 * (1 + POISSON));
  const expected =
    (force * length ** 3) / (3 * YOUNG * INERTIA) +
    (force * length) / (shearModulus * SHEAR_AREA);
  expect(expected).toBeCloseTo(0.191962, 6);
  for (const count of [1, 10]) {
    const model = cantilever(length, count);
    try {
      expect(model.dofCount).toBe(6 * (count + 1));
      const forces = new Float64Array(model.dofCount);
      forces[6 * count + 1] = force;
      const dofs = solve(model, CLAMP, forces);
      expect(Math.abs(dofs[6 * count + 1] / expected - 1)).toBeLessThan(1e-9);
      const translations = model.translations(dofs);
      expect(translations.length).toBe(3 * (count + 1));
      expect(translations[3 * count + 1]).toBe(dofs[6 * count + 1]);
    } finally {
      model.free();
    }
  }
});

test("a beam free to spin about its axis fails as not fully constrained", () => {
  const model = cantilever(100, 5);
  let failure = null;
  try {
    const forces = new Float64Array(model.dofCount);
    forces[6 * 5 + 3] = 1_000;
    // Every DOF of the root but its twist θx.
    solve(model, [0, 1, 2, 4, 5], forces);
  } catch (err) {
    const text = `${err.name}: ${err.message}`;
    failure = new WorkerTaskError(text, "solving", text, rustFailureClass(err));
  } finally {
    model.free();
  }
  expect(failure?.english).toContain("not fully constrained");
  expect(classifyFailure(failure)).toEqual({
    error_category: "numerical_failure",
    numerical_reason: "singular_matrix",
  });
});

test("a malformed beam model is refused with its reason", () => {
  expect(
    () =>
      new fem.BeamModel(
        new Float64Array([0, 0, 0, 100, 0, 0]),
        new Uint32Array([0, 1]),
        new Float64Array([1, 0, 0]),
        new Float64Array([AREA, INERTIA, INERTIA, 0, TORSION, 1, 1]),
        new Uint32Array(1),
        new Uint32Array(1),
        new Float64Array([YOUNG, POISSON]),
      ),
  ).toThrow("lies along the beam axis");
});
