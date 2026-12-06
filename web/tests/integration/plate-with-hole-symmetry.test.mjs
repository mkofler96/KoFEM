// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The plate-with-hole symmetry example (/examples/plate-with-hole-symmetry/,
// KOF-427) publishes what its recipes give: the opened quarter model rebuilt
// here reads the published Kt to the last bit, the whole strip and the
// quarter agree within the tolerances the page states, and the off-centre
// pull, which a quarter cannot hold, misses by far more than them.

import { beforeAll, describe, expect, test } from "bun:test";
import recipes from "../../../examples/gallery/recipes/index.mjs";
import { showcaseRecord } from "../../../examples/validation/catalog.mjs";
import { buildFromRecipe } from "../../../examples/validation/lib/pipeline.mjs";

const ID = "plate-with-hole-symmetry";

let record = null;
let build = null;
beforeAll(async () => {
  record = showcaseRecord(ID);
  build = await buildFromRecipe(ID, recipes[ID]);
});

const pct = (value, reference) => (100 * (value - reference)) / reference;

describe("the plate-with-hole symmetry example", () => {
  test("opens the quarter model whose Kt it publishes", () => {
    expect(build.fe).toBe(record.fe);
    expect(record.models.quarter.kt).toBe(record.fe);
  });

  test("solves the whole strip with about four times the quarter's unknowns", () => {
    const { full, quarter } = record.models;
    expect(full.dofs / quarter.dofs).toBeGreaterThan(3.5);
    expect(full.dofs / quarter.dofs).toBeLessThan(4.5);
    expect(full.solveSeconds).toBeGreaterThan(0);
    expect(quarter.solveSeconds).toBeGreaterThan(0);
  });

  test("the quarter reads the whole strip's Kt and displacements within the stated tolerances", () => {
    const { full, quarter } = record.models;
    const { ktPct, displacementPct } = record.tolerance;
    expect(Math.abs(pct(quarter.kt, full.kt))).toBeLessThan(ktPct);
    expect(record.points.length).toBeGreaterThan(0);
    for (const p of record.points)
      expect(
        Math.abs(pct(p.quarter, p.full)),
        `${p.label} ${p.component}`,
      ).toBeLessThan(displacementPct);
  });

  test("the off-centre pull breaks the symmetry by far more than the tolerances", () => {
    const full = record.models["full-off-centre"];
    const quarter = record.models["quarter-off-centre"];
    // The whole strip bends in its plane: the hole's two halves differ.
    expect(full.ktUpper).not.toBeCloseTo(full.ktLower, 1);
    expect(Math.abs(pct(quarter.kt, full.kt))).toBeGreaterThan(
      10 * record.tolerance.ktPct,
    );
    for (const p of record.offCentrePoints)
      if (Math.abs(p.full) > 1e-3)
        expect(Math.abs(pct(p.quarter, p.full))).toBeGreaterThan(
          10 * record.tolerance.displacementPct,
        );
  });
});
