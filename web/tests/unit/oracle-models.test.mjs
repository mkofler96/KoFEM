// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The MBB beam is two models (KOF-315). The page's example optimizes on a
// 2.5 mm mesh and has no C++ result; a hidden model keeps the 5 mm mesh and
// settings the removed C++ optimizer was run on, so the oracle
// (examples/validation/oracle.mjs) still compares the Rust optimizer with it.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  ORACLE_EXAMPLES,
  oracleModels,
} from "../../../examples/validation/oracle-models.mjs";
import { planOracle } from "../../../examples/validation/lib/oracle-plan.mjs";
import { ORDER } from "../../../examples/validation/catalog.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path) => readFileSync(join(here, "../..", path), "utf8");
const stored = JSON.parse(
  read("../examples/validation/oracle-reference.json"),
).examples;
const plans = planOracle(ORACLE_EXAMPLES, stored);
const planOf = (id) => plans.find((plan) => plan.id === id);

const HIDDEN = "mbb-beam-topopt-oracle";

describe("the MBB beam's two models", () => {
  test("the page's example has no stored C++ result", () => {
    expect(planOf("mbb-beam-topopt").entries).toBeNull();
  });

  test("the hidden model carries both stored C++ results", () => {
    const entries = planOf(HIDDEN).entries;
    expect(entries.map((e) => [e.method, e.entry.id])).toEqual([
      ["simp", `${HIDDEN} (SIMP)`],
      ["level_set", `${HIDDEN} (level set)`],
    ]);
    // The mesh the C++ optimizer ran on.
    for (const { entry } of entries)
      expect([entry.nodes, entry.elements]).toEqual([2225, 7887]);
  });

  test("the hidden model keeps the mesh and settings of the C++ run", () => {
    const model = oracleModels[HIDDEN];
    expect(model.mesh).toEqual({ maxElementSize: 5, order: 1 });
    expect(model.optimize).toEqual({
      objective: "min_compliance",
      volumeFraction: 0.5,
      penalty: 3,
      filterRadius: 10,
      moveLimit: 0.2,
      maxIterations: 200,
      tolerance: 0.01,
      projection: false,
      keepLoadsAndSupportsSolid: false,
    });
  });

  test("the hidden model is published nowhere", () => {
    expect(ORDER).not.toContain(HIDDEN);
    expect(read("public/examples/start-panel.json")).not.toContain(HIDDEN);
    expect(read("public/sitemap.xml")).not.toContain(HIDDEN);
    expect(existsSync(join(here, "../../examples", HIDDEN))).toBe(false);
  });
});
