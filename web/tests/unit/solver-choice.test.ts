// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Solve panel's solver choice per model kind (KOF-561): which methods the
// model can run, which is preselected, and why one it cannot run is not
// available. Decided from the route the worker takes, so the panel offers only
// what the solve runs (KOF-415: no method is swapped behind the user's back).

import { describe, expect, test } from "bun:test";
import type { Element } from "../../src/workers/solverTypes";
import { solverChoice } from "../../src/lib/solve/amg";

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
const shellOnlyReason = "it does not support shell-only models";
const shellBodyReason = "it does not support bodies solved as shells";
const planeReason = "it does not support 2D models";
const shellsWithHexesReason = "it does not support shells mixed with hexahedra";

const solid = { path: "solid" } as const;
const coupled = { path: "coupled" } as const;
const shell = { path: "shell" } as const;
const autoShell = { path: "auto-shell", shellBodyIds: new Set([1]) } as const;
const plane = { path: "plane" } as const;

// The options as [method, reason it is not available or null].
const offered = (choice: ReturnType<typeof solverChoice>) =>
  choice.options.map((option) => [option.method, option.unavailable]);

describe("solverChoice", () => {
  test("a solid model offers AMG and Gauss–Seidel and preselects AMG", () => {
    const choice = solverChoice(null, solid, null, [tet]);
    expect(offered(choice)).toEqual([
      ["amg", null],
      ["gauss-seidel", null],
    ]);
    expect(choice.selected.method).toBe("amg");
    expect(choice.selected.unavailable).toBeNull();
  });

  test("a solid model with couplings offers both too", () => {
    const choice = solverChoice(null, coupled, null, [tet]);
    expect(offered(choice)).toEqual([
      ["amg", null],
      ["gauss-seidel", null],
    ]);
    expect(choice.selected.method).toBe("amg");
  });

  test("a shell model preselects incomplete Cholesky and marks the others not available", () => {
    const choice = solverChoice(null, shell, shellOnlyReason, [facet]);
    expect(offered(choice)).toEqual([
      ["amg", shellOnlyReason],
      ["gauss-seidel", "it does not support shells"],
      ["incomplete-cholesky", null],
    ]);
    expect(choice.selected.method).toBe("incomplete-cholesky");
    expect(choice.selected.unavailable).toBeNull();
  });

  test("an auto-shell model preselects incomplete Cholesky", () => {
    const choice = solverChoice(null, autoShell, shellBodyReason, [tet]);
    expect(offered(choice)).toEqual([
      ["amg", shellBodyReason],
      ["gauss-seidel", "it does not support shells"],
      ["incomplete-cholesky", null],
    ]);
    expect(choice.selected.method).toBe("incomplete-cholesky");
  });

  test("a mixed model runs AMG or incomplete Cholesky, not Gauss–Seidel", () => {
    const choice = solverChoice(null, coupled, null, [tet, facet]);
    expect(offered(choice)).toEqual([
      ["amg", null],
      ["gauss-seidel", "it does not support shells"],
      ["incomplete-cholesky", null],
    ]);
    expect(choice.selected.method).toBe("amg");
  });

  test("a mixed model AMG cannot take preselects incomplete Cholesky", () => {
    const choice = solverChoice(null, coupled, shellsWithHexesReason, [
      tet,
      facet,
    ]);
    expect(choice.options[0]).toEqual({
      method: "amg",
      unavailable: shellsWithHexesReason,
      recommended: false,
    });
    expect(choice.selected.method).toBe("incomplete-cholesky");
  });

  test("a 2D model preselects incomplete Cholesky", () => {
    const choice = solverChoice(null, plane, planeReason, []);
    expect(offered(choice)).toEqual([
      ["amg", planeReason],
      ["gauss-seidel", planeReason],
      ["incomplete-cholesky", null],
    ]);
    expect(choice.selected.method).toBe("incomplete-cholesky");
  });

  test("a chosen method the model cannot run stays selected, marked not available", () => {
    const amg = solverChoice("amg", shell, shellOnlyReason, [facet]);
    expect(amg.selected).toEqual({
      method: "amg",
      unavailable: shellOnlyReason,
      recommended: false,
    });
    const gaussSeidel = solverChoice("gauss-seidel", plane, planeReason, []);
    expect(gaussSeidel.selected).toEqual({
      method: "gauss-seidel",
      unavailable: planeReason,
      recommended: false,
    });
  });

  test("incomplete Cholesky chosen on a model that became solid is shown as not available", () => {
    const choice = solverChoice("incomplete-cholesky", solid, null, [tet]);
    expect(choice.options.map((option) => option.method)).toEqual([
      "amg",
      "gauss-seidel",
      "incomplete-cholesky",
    ]);
    expect(choice.selected.method).toBe("incomplete-cholesky");
    expect(choice.selected.unavailable).toBe(
      "it is used only for shells and 2D models",
    );
  });

  test("AMG is marked recommended only where the model runs it", () => {
    const recommended = (choice: ReturnType<typeof solverChoice>) =>
      choice.options
        .filter((option) => option.recommended)
        .map((option) => option.method);
    expect(recommended(solverChoice(null, solid, null, [tet]))).toEqual([
      "amg",
    ]);
    expect(
      recommended(solverChoice(null, coupled, null, [tet, facet])),
    ).toEqual(["amg"]);
    expect(
      recommended(solverChoice(null, shell, shellOnlyReason, [facet])),
    ).toEqual([]);
  });

  test("a chosen method the model runs is kept", () => {
    expect(solverChoice("gauss-seidel", solid, null, [tet]).selected).toEqual({
      method: "gauss-seidel",
      unavailable: null,
      recommended: false,
    });
  });
});
