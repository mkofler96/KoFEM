// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The preconditioner a solve runs for the requested method: the method itself
// when the route runs it, else a refusal that says why (KOF-561). No method
// is swapped for another behind the caller's back (KOF-415), whether the
// request comes from the Solve panel, a script or a test.

import { describe, expect, test } from "bun:test";
import type { Element } from "../../src/workers/solverTypes";
import { solvePreconditioner } from "../../src/lib/solve/amg";

const tet: Element = {
  id: 1,
  type: "CTETRA",
  nodeIds: [1, 2, 3, 4],
  propertyId: 1,
};
const facet: Element = {
  id: 2,
  type: "CTRIA3",
  nodeIds: [1, 2, 3],
  propertyId: 2,
};
const shellsOnly = { path: "shell" } as const;
const autoShell = { path: "auto-shell", shellBodyIds: new Set([1]) } as const;
const coupled = { path: "coupled" } as const;
const solid = { path: "solid" } as const;
const shellBodyReason = "it does not support bodies solved as shells";

describe("solvePreconditioner", () => {
  test("an all-solid model solves with AMG or Gauss–Seidel", () => {
    expect(solvePreconditioner("gauss-seidel", solid, null, [tet])).toBe(
      "gauss-seidel",
    );
    expect(solvePreconditioner("amg", solid, null, [tet])).toBe("amg");
    expect(solvePreconditioner("gauss-seidel", coupled, null, [tet])).toBe(
      "gauss-seidel",
    );
  });

  test("a model with shells solves with incomplete Cholesky, or AMG where it takes the shells", () => {
    expect(
      solvePreconditioner("incomplete-cholesky", shellsOnly, "x", [facet]),
    ).toBe("incomplete-cholesky");
    expect(
      solvePreconditioner("incomplete-cholesky", autoShell, shellBodyReason, [
        tet,
      ]),
    ).toBe("incomplete-cholesky");
    expect(solvePreconditioner("amg", coupled, null, [tet, facet])).toBe("amg");
  });

  test("Gauss–Seidel on a model with shells is refused, not swapped", () => {
    for (const [route, reason, elements] of [
      [shellsOnly, "it does not support shell-only models", [facet]],
      [coupled, null, [tet, facet]],
      [autoShell, shellBodyReason, [tet]],
    ] as const)
      expect(() =>
        solvePreconditioner("gauss-seidel", route, reason, elements),
      ).toThrow(
        "Gauss–Seidel is not available for this model (it does not support shells). Choose another solver.",
      );
  });

  test("AMG that cannot take the model is refused with its reason", () => {
    expect(() =>
      solvePreconditioner("amg", autoShell, shellBodyReason, [tet]),
    ).toThrow(
      "AMG multigrid is not available for this model (it does not support bodies solved as shells). Choose another solver.",
    );
  });

  test("incomplete Cholesky on an all-solid model is refused", () => {
    expect(() =>
      solvePreconditioner("incomplete-cholesky", solid, null, [tet]),
    ).toThrow(
      "Incomplete Cholesky is not available for this model (it is used only for shells and 2D models).",
    );
  });
});
