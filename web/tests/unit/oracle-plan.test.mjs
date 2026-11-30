// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which stored C++ result each published example is compared with
// (examples/validation/lib/oracle-plan.mjs, KOF-536).

import { describe, expect, test } from "bun:test";
import {
  oracleRows,
  planOracle,
} from "../../../examples/validation/lib/oracle-plan.mjs";

const staticRecipe = {};
const topOptRecipe = { optimize: {} };

describe("oracleRows", () => {
  test("a static example is stored under its own id, with no method", () => {
    expect(oracleRows("axial-bar", staticRecipe)).toEqual([
      { method: null, id: "axial-bar" },
    ]);
  });

  test("a topology optimization is stored once per method", () => {
    expect(oracleRows("mbb", topOptRecipe)).toEqual([
      { method: "simp", id: "mbb (SIMP)" },
      { method: "level_set", id: "mbb (level set)" },
    ]);
  });
});

describe("planOracle", () => {
  test("an example with a stored result is compared with it", () => {
    const entry = { id: "axial-bar", reference: { fe: 1 } };
    const [plan] = planOracle(
      [{ id: "axial-bar", recipe: staticRecipe }],
      [entry],
    );
    expect(plan.entries).toEqual([{ method: null, entry }]);
  });

  test("a topology optimization is compared once per method", () => {
    const simp = { id: "mbb (SIMP)" };
    const levelSet = { id: "mbb (level set)" };
    const [plan] = planOracle(
      [{ id: "mbb", recipe: topOptRecipe }],
      [levelSet, simp],
    );
    expect(plan.entries).toEqual([
      { method: "simp", entry: simp },
      { method: "level_set", entry: levelSet },
    ]);
  });

  test("an example the record does not name was added after the C++ solvers left, and says so", () => {
    const [plan] = planOracle([{ id: "nafems-le1", recipe: staticRecipe }], []);
    expect(plan.entries).toBeNull();
  });

  test("a stored result no example produces is an error, naming it", () => {
    expect(() =>
      planOracle(
        [{ id: "cooks-membrane-p2", recipe: staticRecipe }],
        [{ id: "cooks-membrane" }],
      ),
    ).toThrow('"cooks-membrane"');
  });

  test("a topology optimization with only one method stored is an error", () => {
    expect(() =>
      planOracle([{ id: "mbb", recipe: topOptRecipe }], [{ id: "mbb (SIMP)" }]),
    ).toThrow('"mbb (level set)"');
  });

  test("two examples with one id are an error", () => {
    expect(() =>
      planOracle(
        [
          { id: "axial-bar", recipe: staticRecipe },
          { id: "axial-bar", recipe: staticRecipe },
        ],
        [{ id: "axial-bar" }],
      ),
    ).toThrow('"axial-bar"');
  });
});
