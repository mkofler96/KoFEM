// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "bun:test";

// A cancelled run keeps its last streamed design (KOF-629), so each streamed
// design carries what Results, the report and the file show for it: the
// history up to its iteration, the run's length scale and, for the level set,
// φ. `run` is a finished run's result with `streamed` holding
// { iteration, density, design } per streamed step.
export function expectStreamedDesignsComplete(run) {
  expect(run.streamed.length).toBeGreaterThan(0);
  for (const { iteration, design } of run.streamed) {
    expect(design.history.map((entry) => entry.it)).toEqual(
      Array.from({ length: iteration }, (_, index) => index + 1),
    );
    expect(design.history).toEqual(run.history.slice(0, iteration));
    expect(design.lengthScale).toBe(run.lengthScale);
    if (run.levelSet === undefined) expect(design.levelSet).toBeUndefined();
    else expect(design.levelSet).toBeInstanceOf(Float64Array);
  }
  if (run.levelSet !== undefined)
    expect(Array.from(run.streamed.at(-1).design.levelSet)).toEqual(
      Array.from(run.levelSet),
    );
}
