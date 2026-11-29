// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// NAFEMS LE8 is measured against the thin-shell solution of its geometry,
// with a band from its mesh study, and keeps the NAFEMS target as context
// (KOF-479). The integration test nafems-le8-thin-shell.test.mjs reproduces
// the reference from the case's meridian.

import { expect, test } from "bun:test";
import le8, {
  NAFEMS_TARGET,
  THIN_SHELL_REFERENCE,
} from "../../../examples/validation/cases/nafems-le8.mjs";

test("LE8 is measured against the thin-shell solution within 3 %", () => {
  expect(le8.recipe.readout.reference).toBe(THIN_SHELL_REFERENCE);
  expect(le8.recipe.readout.formula).toBe("axisymmetric thin-shell solution");
  expect(le8.tolPct).toBe(3);
});

test("LE8 keeps the NAFEMS target as context", () => {
  expect(NAFEMS_TARGET).toBe(94.5);
});
