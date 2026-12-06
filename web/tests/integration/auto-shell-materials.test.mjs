// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Per-body materials on the solve-time auto-shell path (KOF-415): a model
// whose Shell body is idealised at solve time takes one material per body,
// as the explicit mixed path does (coupledMaterials.ts
// mixedCoupledMaterials), instead of refusing a solid domain of several
// materials.
//
// The model is a thin plate on a block split into two bodies
// (tests/support/plate-on-blocks.mjs). Each case checks what a per-body
// material must give:
//   - two materials of equal E and ν give exactly the one-material answer;
//   - a stiffer right block lowers the tip deflection, but less than making
//     the whole block that stiff, so the second material reaches its own
//     body's tets only.

import { beforeAll, describe, expect, test } from "bun:test";
import { prepareAutoCoupledSolve } from "../../src/lib/solve/autoShell.ts";
import { solveCoupledInRust } from "../../src/lib/solve/coupledRust.ts";
import { plateOnBlocks } from "../support/plate-on-blocks.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const silent = () => undefined;
const neverAsk = () => {
  throw new Error("the CG budget ran out — no continuation in this test");
};

const steel = (id, young = 210000) => ({
  id,
  name: `steel ${id}`,
  young,
  poisson: 0.3,
  density: 7.85e-9,
});

// The plate (body 1) is Shell; the left block (2) and the right block (3)
// take materials `left` and `right`.
function model(left, right) {
  const { tip, ...data } = plateOnBlocks();
  const materials = [steel(1), left, right].filter(
    (material, index, all) =>
      all.findIndex((other) => other.id === material.id) === index,
  );
  return {
    tip,
    data: {
      ...data,
      materials,
      properties: [
        { id: 1, materialId: 1, discretization: "shell" },
        { id: 2, materialId: left.id, discretization: "solid" },
        { id: 3, materialId: right.id, discretization: "solid" },
      ],
    },
  };
}

// The most negative w of the plate's loaded edge.
async function tipDeflection(left, right) {
  const { tip, data } = model(left, right);
  const auto = prepareAutoCoupledSolve(data, new Set([1]), silent);
  if (auto === null) throw new Error("the auto-shell path did not apply");
  const raw = await solveCoupledInRust(
    fem,
    auto,
    "incomplete-cholesky",
    undefined,
    neverAsk,
    silent,
  );
  const { displacements } = auto.mapResult(raw);
  const index = new Map(data.nodes.map((node, i) => [node.id, i]));
  return Math.min(...tip.map((id) => displacements[3 * index.get(id) + 2]));
}

describe("auto-shell with two solid materials", () => {
  test("is built with one material per solid body", () => {
    const { data } = model(steel(2), steel(3, 70000));
    const auto = prepareAutoCoupledSolve(data, new Set([1]), silent);
    expect(auto).not.toBeNull();
    const mat = JSON.parse(auto.matJson);
    expect(mat.solid).toEqual([
      { young_modulus: 210000, poisson_ratio: 0.3 },
      { young_modulus: 70000, poisson_ratio: 0.3 },
    ]);
    expect(mat.shell).toEqual([{ young_modulus: 210000, poisson_ratio: 0.3 }]);
    // Each pool tet selects its own body's material.
    expect(Array.from(auto.mesh.attributes)).toEqual(
      auto.tetBodies.map((body) => body - 1),
    );
    expect(Array.from(auto.mesh.shell_attributes)).toEqual(
      auto.triangleBodies.map(() => 1),
    );
  });

  let shared = 0;
  let equal = 0;
  let stifferRight = 0;
  let stifferBoth = 0;
  beforeAll(async () => {
    shared = await tipDeflection(steel(2), steel(2));
    equal = await tipDeflection(steel(2), steel(3));
    stifferRight = await tipDeflection(steel(2), steel(3, 4 * 210000));
    stifferBoth = await tipDeflection(
      steel(2, 4 * 210000),
      steel(3, 4 * 210000),
    );
  });

  test("the plate bends down under the tip load", () => {
    expect(shared).toBeLessThan(0);
  });

  test("two materials of equal stiffness give the one-material answer", () => {
    expect(Math.abs(equal - shared)).toBeLessThanOrEqual(
      1e-9 * Math.abs(shared),
    );
  });

  test("a stiffer right block reaches its own tets only", () => {
    expect(-stifferRight).toBeLessThan(-shared);
    expect(-stifferRight).toBeGreaterThan(-stifferBoth);
  });
});
