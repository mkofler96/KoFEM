// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Statements of the Theory Guide about what the app does, checked against
// the app (KOF-634). They read the committed pages, which CI keeps current
// with their generator (tests/integration/theory.test.mjs).

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../../", import.meta.url));
const page = (slug) =>
  readFileSync(resolve(web, "theory", slug, "index.html"), "utf8");

describe("the Theory Guide says what the app does", () => {
  test("the app reports support reactions (crates/kofem-fem/src/reactions.rs)", () => {
    const html = page("numerical-methods/loads-and-constraints");
    expect({
      saysNotReported: html.includes("does not currently report"),
      citesReactions: html.includes("crates/kofem-fem/src/reactions.rs"),
    }).toEqual({ saysNotReported: false, citesReactions: true });
  });

  test("the app warns about thin walls of linear elements (web/src/lib/solve/thinWall.ts)", () => {
    const html = page("numerical-methods/elements-and-quadrature");
    expect({
      saysNoWarning: html.includes("does not currently warn"),
      citesWarning: html.includes("web/src/lib/solve/thinWall.ts"),
    }).toEqual({ saysNoWarning: false, citesWarning: true });
  });

  test("the overview mentions planned topics only when the contents list one", () => {
    const html = readFileSync(resolve(web, "theory/index.html"), "utf8");
    const planned = html.includes('class="planned"');
    expect({ promisesPlanned: html.includes("Planned topics") }).toEqual({
      promisesPlanned: planned,
    });
  });
});
