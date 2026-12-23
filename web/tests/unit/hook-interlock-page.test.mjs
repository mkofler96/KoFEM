// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hook interlock page states the fine mesh's solve cost from the record
// it renders (examples/validation/textbook/hook-interlock.mjs), not a number
// written into the text that a regenerated record can contradict.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import page from "../../../examples/validation/textbook/hook-interlock.mjs";

const record = JSON.parse(
  readFileSync(
    new URL(
      "../../../examples/gallery/showcase/hook-interlock.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const tex = (s) => s;
const discussion = (row) => page.discussion({ row, tex });

describe("hook interlock page, mesh study", () => {
  test("states the fine mesh's solve time as the record's ratio", () => {
    const row = {
      ...record,
      solveSeconds: 200,
      meshStudy: {
        ...record.meshStudy,
        fine: { ...record.meshStudy.fine, solveSeconds: 300 },
      },
    };
    expect(discussion(row)).toContain("1.5 times as long to solve");
  });

  test("refuses a fine mesh that solved no slower", () => {
    const row = {
      ...record,
      solveSeconds: 300,
      meshStudy: {
        ...record.meshStudy,
        fine: { ...record.meshStudy.fine, solveSeconds: 300 },
      },
    };
    expect(() => discussion(row)).toThrow("no longer than the example's");
  });

  test("the committed record's ratio", () => {
    const ratio = record.meshStudy.fine.solveSeconds / record.solveSeconds;
    expect(discussion(record)).toContain(
      `${ratio.toFixed(1)} times as long to solve`,
    );
  });
});
