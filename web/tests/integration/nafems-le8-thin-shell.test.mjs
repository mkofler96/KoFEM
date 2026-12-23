// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// NAFEMS LE8's reference is the thin-shell solution of its own meridian
// (KOF-479): the Rust axisymmetric Kirchhoff shell, run on the meridian the
// case stores, reproduces the value the case publishes.

import { beforeAll, expect, test } from "bun:test";
import { loadFem } from "../support/wasm.mjs";
import {
  THIN_SHELL_REFERENCE,
  thinShell,
} from "../../../examples/validation/cases/nafems-le8.mjs";

let fem;
beforeAll(async () => {
  fem = await loadFem();
});

test("the Rust thin-shell solution of LE8's meridian reproduces its reference", () => {
  const shell = new fem.AxisymmetricShell(
    thinShell.start[0],
    thinShell.start[1],
    thinShell.thickness,
    thinShell.young,
    thinShell.poisson,
    thinShell.pressure,
  );
  try {
    for (const segment of thinShell.segments) {
      if (segment.type === "line") shell.line(segment.to[0], segment.to[1]);
      else
        shell.arc(
          segment.to[0],
          segment.to[1],
          segment.center[0],
          segment.center[1],
          segment.ccw,
        );
    }
    const [, , , order, extrapolated] = shell.jointHoopStress(
      thinShell.joint,
      thinShell.thickness / 2,
      thinShell.frustum,
    );
    expect(order).toBeGreaterThan(0.8);
    expect(Math.abs(extrapolated - THIN_SHELL_REFERENCE)).toBeLessThan(5e-4);
  } finally {
    shell.free();
  }
});
