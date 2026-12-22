// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect } from "bun:test";

// A cancelled run keeps its last streamed design (KOF-629), so the stream
// carries what Results, the report and the file show for it: the history, the
// run's length scale and, for the level set, φ and whether the load path is
// broken. Each design sends only the history entries after the previous one
// (`historyFrom` is where they start), so a long run streams O(N) entries,
// not O(N²). `run` is a finished run's result with `streamed` holding
// { iteration, density, design } per streamed step.
export function expectStreamedDesignsComplete(run) {
  expect(run.streamed.length).toBeGreaterThan(0);
  let history = [];
  let previous = 0;
  for (const { iteration, design } of run.streamed) {
    expect(design.historyFrom).toBe(previous);
    expect(design.history.length).toBe(iteration - previous);
    history = [...history.slice(0, design.historyFrom), ...design.history];
    expect(history.map((entry) => entry.it)).toEqual(
      Array.from({ length: iteration }, (_, index) => index + 1),
    );
    expect(history).toEqual(run.history.slice(0, iteration));
    expect(design.lengthScale).toBe(run.lengthScale);
    if (run.levelSet === undefined) {
      expect(design.levelSet).toBeUndefined();
      expect(design.loadPathBroken).toBeUndefined();
    } else {
      expect(design.levelSet).toBeInstanceOf(Float64Array);
      expect(typeof design.loadPathBroken).toBe("boolean");
    }
    previous = iteration;
  }
  if (run.levelSet !== undefined) {
    const last = run.streamed.at(-1).design;
    expect(Array.from(last.levelSet)).toEqual(Array.from(run.levelSet));
    expect(last.loadPathBroken).toBe(run.loadPathBroken);
  }
}
