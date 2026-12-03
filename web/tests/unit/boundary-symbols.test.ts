// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-537: every Boundary conditions row in the model tree, and every card
// header in the panel, shows a symbol for its kind instead of a coloured dot.
// One symbol per kind (the maintainer's Option 2A): one for every support,
// one per load kind, and one each for tie, contact, coupling, temperature
// change and interface. Each symbol keeps its kind's colour; the three load
// symbols share the load colour.

import { describe, expect, test } from "bun:test";
import {
  BOUNDARY_SYMBOLS,
  boundarySymbol,
  SYMBOL_HUE,
  type BoundaryRow,
} from "../../src/lib/boundarySymbols";
import { loadKind, type NamedLoadGroup } from "../../src/store/boundaryGroups";

describe("boundarySymbol", () => {
  const cases: [BoundaryRow, string][] = [
    [{ kind: "bc" }, "support"],
    [{ kind: "load", load: "force" }, "force"],
    [{ kind: "load", load: "moment" }, "moment"],
    [{ kind: "load", load: "pressure" }, "pressure"],
    [{ kind: "tie" }, "tie"],
    [{ kind: "contact" }, "contact"],
    [{ kind: "coupling" }, "coupling"],
    [{ kind: "temperature" }, "temperature"],
    [{ kind: "interface" }, "interface"],
  ];
  for (const [row, symbol] of cases) {
    test(`${JSON.stringify(row)} shows the ${symbol} symbol`, () => {
      expect(boundarySymbol(row)).toBe(symbol);
    });
  }

  test("every kind gets a symbol of its own", () => {
    const symbols = cases.map(([row]) => boundarySymbol(row));
    expect(new Set(symbols).size).toBe(cases.length);
    expect([...symbols].sort()).toEqual([...BOUNDARY_SYMBOLS].sort());
  });

  test("a load saved before loads had a kind shows the kind its DOF implies", () => {
    const legacyMoment: NamedLoadGroup = {
      id: 1,
      name: "Torque",
      dof: 4,
      totalForce: 100,
      faces: [],
    };
    expect(boundarySymbol({ kind: "load", load: loadKind(legacyMoment) })).toBe(
      "moment",
    );
  });
});

describe("SYMBOL_HUE", () => {
  test("the three load symbols share the load colour", () => {
    expect(SYMBOL_HUE.force).toBe("load");
    expect(SYMBOL_HUE.moment).toBe("load");
    expect(SYMBOL_HUE.pressure).toBe("load");
  });

  test("every other symbol keeps its own kind's colour", () => {
    expect(SYMBOL_HUE.support).toBe("support");
    for (const symbol of [
      "tie",
      "contact",
      "coupling",
      "temperature",
      "interface",
    ] as const)
      expect(SYMBOL_HUE[symbol]).toBe(symbol);
  });
});
