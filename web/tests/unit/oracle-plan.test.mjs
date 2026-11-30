// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which stored C++ result each published example is compared with
// (examples/validation/oracle.mjs, KOF-536). The C++ solvers left the engine
// with KOF-309, so oracle-reference.json is a closed record: an example it
// does not name was added later and has no C++ result, while a stored result
// that no example produces any more means an example was renamed or removed.

import { describe, expect, test } from "bun:test";
import {
  ADDED_AFTER_CPP,
  oracleIds,
  planOracle,
} from "../../../examples/validation/lib/oracle-plan.mjs";

const staticRecipe = {};
const topOptRecipe = { optimize: {} };

describe("oracleIds", () => {
  test("a static example is stored under its own id", () => {
    expect(oracleIds("axial-bar", staticRecipe)).toEqual(["axial-bar"]);
  });

  test("a topology optimization is stored once per method", () => {
    expect(oracleIds("mbb", topOptRecipe)).toEqual([
      "mbb (SIMP)",
      "mbb (level set)",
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
    expect(plan.entries).toEqual([entry]);
  });

  test("a topology optimization is compared once per method", () => {
    const simp = { id: "mbb (SIMP)" };
    const levelSet = { id: "mbb (level set)" };
    const [plan] = planOracle(
      [{ id: "mbb", recipe: topOptRecipe }],
      [levelSet, simp],
    );
    expect(plan.entries).toEqual([simp, levelSet]);
  });

  test("an example the record does not name was added after the C++ solvers left, and says so", () => {
    const [plan] = planOracle([{ id: "nafems-le1", recipe: staticRecipe }], []);
    expect(plan.entries).toBeNull();
    expect(ADDED_AFTER_CPP).toContain("KOF-309");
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
