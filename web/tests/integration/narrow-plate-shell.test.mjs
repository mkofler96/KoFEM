// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A Shell plate narrower than the thickest wall solves like a wide one. Its
// long edge faces are closer together than a tenth of its diagonal, and were
// taken for a second wall across the plate (the Rust side of it:
// crates/kofem-shellize/tests/edge_strips.rs).

import { beforeAll, expect, test } from "bun:test";
import { prepareAutoShellSolve } from "../../src/lib/solve/autoShell.ts";
import { solveShellInRust } from "../../src/lib/solve/shellRust.ts";
import {
  cantileverPlate,
  PLATE,
  TIP_DEFLECTION,
} from "../support/cantilever-plate.mjs";
import { loadFem } from "../support/wasm.mjs";

let fem = null;
beforeAll(async () => {
  fem = await loadFem();
});

const silent = () => undefined;
const neverAsk = () => {
  throw new Error("the CG budget ran out — no continuation in this test");
};

for (const width of [20, 12])
  test(`a ${width} mm wide cantilever plate deflects by F·L³/(3·E·I)`, async () => {
    const model = cantileverPlate(width);
    const auto = prepareAutoShellSolve(model, new Set([1]), silent);
    if (auto.kind !== "pure") throw new Error(`took the ${auto.kind} path`);
    const result = await solveShellInRust(
      fem,
      auto.solve,
      undefined,
      neverAsk,
      silent,
    );
    const { displacements } = auto.solve.mapResult(result);
    const reference = (-TIP_DEFLECTION * PLATE.width) / width;
    const tip = model.nodes.flatMap((node, i) =>
      node.x === PLATE.length ? [displacements[3 * i + 2]] : [],
    );
    expect(tip.length).toBe(6);
    for (const w of tip)
      expect(Math.abs(w / reference - 1)).toBeLessThan(0.005);
  });
