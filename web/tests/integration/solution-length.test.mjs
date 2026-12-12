// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every browser binding that reads a solution back (translations, rotations,
// stresses) refuses an array that is not six DOFs per node of its model
// (KOF-571). Without the check, `as_chunks` drops a trailing partial node and
// a mis-sized solution becomes a silently truncated displacement field. Each
// binding gets one array a DOF short, which a lenient `>=`/`<=` check would
// let through, and one a whole node too long.

import { beforeAll, describe, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const MATERIAL = [210_000, 0.3];
const THICKNESS = 1;

function wrongLengths(dofCount) {
  return [dofCount - 1, dofCount + 6];
}

function expectEveryLengthRefused(dofCount, read, message) {
  for (const length of wrongLengths(dofCount)) {
    expect(() => read(new Float64Array(length))).toThrow(message(length));
  }
}

// One tet and one shell facet on its face z = 0: four vertices, 24 DOFs.
function mixedModel() {
  return new fem.MixedModel(
    Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]),
    Uint32Array.from([0, 1, 2, 3]),
    new Uint32Array(1),
    Float64Array.from(MATERIAL),
    Uint32Array.from([0, 1, 2]),
    Float64Array.from([THICKNESS]),
    new Uint32Array(1),
    Float64Array.from(MATERIAL),
    1,
  );
}

describe("MixedModel refuses a solution that does not fit the model", () => {
  const message = (count) => (length) =>
    `the solution has ${length} values, but the model has ${count} DOFs (6 per node)`;
  const bindings = {
    translations: (model, dofs) => model.translations(dofs),
    rotations: (model, dofs) => model.rotations(dofs),
    vonMisesTets: (model, dofs) => model.vonMisesTets(dofs),
    vonMisesTris: (model, dofs) => model.vonMisesTris(dofs),
    stressTensorsTets: (model, dofs) => model.stressTensorsTets(dofs),
    stressTensorsTris: (model, dofs) => model.stressTensorsTris(dofs, "top"),
  };

  test("the model has six DOFs per node", () => {
    const model = mixedModel();
    try {
      expect(model.dofCount).toBe(24);
      expect(model.translations(new Float64Array(24))).toHaveLength(12);
    } finally {
      model.free();
    }
  });

  for (const [name, read] of Object.entries(bindings)) {
    test(name, () => {
      const model = mixedModel();
      try {
        const count = model.dofCount;
        expectEveryLengthRefused(
          count,
          (dofs) => read(model, dofs),
          message(count),
        );
      } finally {
        model.free();
      }
    });
  }
});

const displacementMessage = (count) => (length) =>
  `displacement vector has ${length} entries, but the model has ${count} degrees of freedom`;

test("ShellModel.translations refuses a solution that does not fit the mesh", () => {
  const model = new fem.ShellModel(
    Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    Uint32Array.from([0, 1, 2]),
    Float64Array.from([THICKNESS]),
    new Uint32Array(1),
    Float64Array.from(MATERIAL),
  );
  try {
    const count = model.dofCount;
    expect(count).toBe(18);
    expectEveryLengthRefused(
      count,
      (dofs) => model.translations(dofs),
      displacementMessage(count),
    );
  } finally {
    model.free();
  }
});

test("BeamModel.translations refuses a solution that does not fit the mesh", () => {
  const side = 10;
  const area = side * side;
  const inertia = side ** 4 / 12;
  const model = new fem.BeamModel(
    Float64Array.from([0, 0, 0, 100, 0, 0]),
    Uint32Array.from([0, 1]),
    Float64Array.from([0, 1, 0]),
    Float64Array.from([
      area,
      inertia,
      inertia,
      0,
      0.1406 * side ** 4,
      (5 / 6) * area,
      (5 / 6) * area,
    ]),
    new Uint32Array(1),
    new Uint32Array(1),
    Float64Array.from(MATERIAL),
  );
  try {
    const count = model.dofCount;
    expect(count).toBe(12);
    expectEveryLengthRefused(
      count,
      (dofs) => model.translations(dofs),
      displacementMessage(count),
    );
  } finally {
    model.free();
  }
});
