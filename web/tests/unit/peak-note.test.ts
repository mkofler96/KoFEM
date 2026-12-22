// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-632: the note beside a peak on an idealised support or load is worded
// by one function, which the Results panel and the report both call, so the
// report cannot state something different from the panel.

import { expect, test } from "bun:test";
import "../support/browser-globals.mjs";

const { peakOnBoundaryNote } = await import("../../src/lib/resultStatistics");

test("names the supports and loads at the peak and the P99 to use", () => {
  expect(
    peakOnBoundaryNote(
      [
        { kind: "support", name: "Clamp" },
        { kind: "load", name: "Tip" },
      ],
      150.25,
      "MPa",
    ),
  ).toBe(
    "On support “Clamp” and load “Tip”: likely a singularity. Use P99 = 1.503e+2 MPa.",
  );
});

test("without a P99 it names only where the peak is", () => {
  expect(
    peakOnBoundaryNote([{ kind: "support", name: "Clamp" }], undefined, "MPa"),
  ).toBe("On support “Clamp”: likely a singularity. Use P99.");
});
