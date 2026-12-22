// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An optimization's pre-flight (KOF-622): what its static case checks is one
// row while it passes; a failing check of the case still shows with its
// reason, beside the optimization's own blockers.

import { describe, expect, test } from "bun:test";
import { derivedStudyChecks, type Check } from "../../src/lib/preflight";

const caseRow: Check = { ok: true, label: "Static case · Static 1" };
const mesh: Check = { ok: true, label: "Mesh ready" };
const loads: Check = { ok: true, label: "Loads applied" };

describe("derivedStudyChecks", () => {
  test("a static case that passes is one row", () => {
    expect(derivedStudyChecks(caseRow, [mesh, loads], [])).toEqual([caseRow]);
  });

  test("a failing check of the case shows, and fails the case row", () => {
    const noLoads: Check = { ok: false, label: "No loads" };
    expect(derivedStudyChecks(caseRow, [mesh, noLoads], [])).toEqual([
      { ok: false, label: "Static case · Static 1" },
      noLoads,
    ]);
  });

  test("the study's own blockers follow", () => {
    const blocker: Check = { ok: false, label: "Fix the settings: p ≥ 1" };
    expect(derivedStudyChecks(caseRow, [mesh], [blocker])).toEqual([
      caseRow,
      blocker,
    ]);
  });

  test("without a static case its row fails on its own", () => {
    const none: Check = { ok: false, label: "Choose a static case" };
    expect(derivedStudyChecks(none, [mesh], [])).toEqual([none]);
  });
});
