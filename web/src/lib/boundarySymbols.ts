// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The symbol a Boundary conditions row shows in the model tree and on its
// panel card header (KOF-537): one per kind, by the maintainer's decision
// (Option 2A). A support has one symbol whatever DOFs it holds.

import type { LoadKind } from "../store/boundaryGroups";

export const BOUNDARY_SYMBOLS = [
  "support",
  "force",
  "moment",
  "pressure",
  "tie",
  "contact",
  "coupling",
  "temperature",
  "interface",
] as const;
export type BoundarySymbol = (typeof BOUNDARY_SYMBOLS)[number];

// A row of the Boundary conditions group; a load row needs its load kind.
export type BoundaryRow =
  | {
      kind: "bc" | "tie" | "contact" | "coupling" | "temperature" | "interface";
    }
  | { kind: "load"; load: LoadKind };

export function boundarySymbol(row: BoundaryRow): BoundarySymbol {
  switch (row.kind) {
    case "bc":
      return "support";
    case "load":
      return row.load;
    default:
      return row.kind;
  }
}

// The colour a symbol is drawn in: its kind's, with all loads in one.
export type SymbolHue =
  Exclude<BoundarySymbol, "force" | "moment" | "pressure"> | "load";

export const SYMBOL_HUE: Record<BoundarySymbol, SymbolHue> = {
  support: "support",
  force: "load",
  moment: "load",
  pressure: "load",
  tie: "tie",
  contact: "contact",
  coupling: "coupling",
  temperature: "temperature",
  interface: "interface",
};
