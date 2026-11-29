// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Analyses saved with v0.7.0 open and re-solve on this build (KOF-489, v0.8.0
// gate B). The files in fixtures/v0.7.0-analyses/ were built and saved by the
// v0.7.0 app itself (README.md there says how), and are stored gzipped: the
// test opens the exact bytes v0.7.0 wrote. Never re-save them with this build,
// or they stop being v0.7.0 files.
//
// Each file carries the result v0.7.0 computed. Opening it must restore that
// result, and the static solve (or the optimization) must run again on the
// restored model and replace it. The size of the change against the v0.7.0
// result is printed for the release notes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { test, expect } from "./coverage";
import type { Page } from "@playwright/test";
import { gotoApp } from "./fixtures/app";
import { openTree } from "./fixtures/tree";

const FIXTURES = join(import.meta.dirname, "fixtures", "v0.7.0-analyses");

interface Summary {
  nodes: number;
  elements: number;
  maxDisplacement: number;
  maxVonMises: number;
}

type Store = {
  __kofemStore: {
    getState(): {
      nodes: unknown[];
      elements: unknown[];
      isRunning: boolean;
      result: { displacements: Float64Array; vonMises?: Float64Array } | null;
    };
  };
  __savedResult?: unknown;
};

// The restored model and its result: the peak displacement magnitude and the
// peak von Mises value, the two numbers the Results panel leads with.
function summary(page: Page): Promise<Summary | null> {
  return page.evaluate(() => {
    const state = (window as unknown as Store).__kofemStore.getState();
    if (!state.result) return null;
    const displacements = state.result.displacements;
    let maxDisplacement = 0;
    for (let i = 0; i < displacements.length; i += 3)
      maxDisplacement = Math.max(
        maxDisplacement,
        Math.hypot(
          displacements[i],
          displacements[i + 1],
          displacements[i + 2],
        ),
      );
    let maxVonMises = 0;
    for (const v of state.result.vonMises ?? [])
      maxVonMises = Math.max(maxVonMises, v);
    return {
      nodes: state.nodes.length,
      elements: state.elements.length,
      maxDisplacement,
      maxVonMises,
    };
  });
}

async function open(page: Page, file: string): Promise<Summary> {
  await gotoApp(page);
  await page.locator('input[type="file"][accept=".vtu,.zip"]').setInputFiles({
    name: file,
    mimeType: "application/xml",
    buffer: gunzipSync(readFileSync(join(FIXTURES, `${file}.gz`))),
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Store).__kofemStore.getState().nodes.length,
      ),
    )
    .toBeGreaterThan(0);
  const saved = await summary(page);
  if (!saved) throw new Error(`${file}: opened without its saved result`);
  // Remember the restored result object, so the wait below can tell a fresh
  // result from the one the file brought.
  await page.evaluate(() => {
    const app = window as unknown as Store;
    app.__savedResult = app.__kofemStore.getState().result;
  });
  return saved;
}

// Run the static solve; resolves to the solver's error text when it refuses.
async function resolve(page: Page): Promise<string | null> {
  await openTree(page, "static");
  const run = page.getByRole("button", { name: /Run static solve/ });
  await expect(run).toBeEnabled();
  await run.click();
  const failed = page.getByText(/^Solver error:/);
  let error: string | null = null;
  await expect
    .poll(async () => {
      if (await failed.isVisible()) {
        error = await failed.textContent();
        return true;
      }
      return page.evaluate(() => {
        const app = window as unknown as Store;
        const st = app.__kofemStore.getState();
        return (
          !st.isRunning && st.result !== null && st.result !== app.__savedResult
        );
      });
    })
    .toBe(true);
  return error;
}

const change = (now: number, then: number) => (now - then) / then;

function report(file: string, saved: Summary, now: Summary): void {
  console.log(
    `[saved-analysis] ${JSON.stringify({
      file,
      nodes: now.nodes,
      elements: now.elements,
      maxDisplacement: {
        v070: saved.maxDisplacement,
        now: now.maxDisplacement,
      },
      maxVonMises: { v070: saved.maxVonMises, now: now.maxVonMises },
      changeMaxDisplacement: change(now.maxDisplacement, saved.maxDisplacement),
      changeMaxVonMises: change(now.maxVonMises, saved.maxVonMises),
    })}`,
  );
}

// What each re-solve must give, against the result the file brought.
//   unchanged: no change since v0.7.0 touches this model, so it re-solves to
//     the saved result.
//   bounded:   an intended change moves it (the release notes' table, KOF-489);
//     the re-solve must stay within `limit` of the saved peaks.
//   reference: v0.7.0 got it wrong, so it is checked against the closed form.
type Expectation =
  | { kind: "unchanged" }
  | { kind: "bounded"; limit: number }
  | { kind: "reference"; maxDisplacement: number; tolerance: number };

// Cantilever of solid-coupling-offset.vtu: steel, L = 1000 mm, a 100 × 100 mm
// section, clamped at x = 0; P = 10 kN in −y on a distributing coupling whose
// reference point sits e = 100 mm past the tip. Euler–Bernoulli: the tip
// takes P and the moment P·e, and the reference point rides the tip's
// rotation, so it moves P·L³/(3EI) + P·e·L²/(2EI) + e·(P·L²/(2EI) + P·e·L/EI).
// v0.7.0 measured the coupled patch at its centroid and lost the lever arm
// (KOF-410): 1.905 mm.
const LOAD = 1e4;
const SPAN = 1000;
const OFFSET = 100;
const EI = 210000 * (100 ** 4 / 12);
const COUPLING_TIP =
  (LOAD * SPAN ** 3) / (3 * EI) +
  (LOAD * OFFSET * SPAN ** 2) / (2 * EI) +
  OFFSET * ((LOAD * SPAN ** 2) / (2 * EI) + (LOAD * OFFSET * SPAN) / EI);

const STATIC: [string, Expectation][] = [
  ["solid-cantilever.vtu", { kind: "unchanged" }],
  ["tie-per-body-materials.vtu", { kind: "unchanged" }],
  // The OPT drilling membrane (KOF-453): von Mises −2.1 %. KOF-479 may still
  // move shells before v0.8.0.
  ["shell-plate-with-hole.vtu", { kind: "bounded", limit: 0.05 }],
  [
    "solid-coupling-offset.vtu",
    { kind: "reference", maxDisplacement: COUPLING_TIP, tolerance: 0.02 },
  ],
  // Distributing couplings keep the lever arm (KOF-410): max |u| +43 %; the
  // drilling membrane (KOF-453): von Mises −6 %. No reference checks this
  // unvalidated model, so the bound only catches a re-solve gone wrong.
  ["coupled-crane-hook.vtu", { kind: "bounded", limit: 0.6 }],
];

function check(saved: Summary, now: Summary, expected: Expectation): void {
  const du = change(now.maxDisplacement, saved.maxDisplacement);
  const dvm = change(now.maxVonMises, saved.maxVonMises);
  if (expected.kind === "unchanged") {
    expect(Math.abs(du)).toBeLessThan(1e-9);
    expect(Math.abs(dvm)).toBeLessThan(1e-9);
  } else if (expected.kind === "bounded") {
    expect(Math.abs(du)).toBeLessThan(expected.limit);
    expect(Math.abs(dvm)).toBeLessThan(expected.limit);
  } else
    expect(
      Math.abs(change(now.maxDisplacement, expected.maxDisplacement)),
    ).toBeLessThan(expected.tolerance);
}

for (const [file, expected] of STATIC)
  test(`${file}, saved with v0.7.0, opens and re-solves @pipeline`, async ({
    page,
  }) => {
    const saved = await open(page, file);
    const error = await resolve(page);
    expect(error).toBeNull();
    const now = await summary(page);
    if (!now) throw new Error("no result after the solve");
    report(file, saved, now);
    expect(now.nodes).toBe(saved.nodes);
    expect(now.elements).toBe(saved.elements);
    check(saved, now, expected);
  });

// The v0.7.0 run of this model, by the same recipe and settings: the final
// compliance on the MBB example page then (examples/gallery/showcase).
const MBB_COMPLIANCE_V070 = 47.44957816334279;

test("topopt-mbb-beam.vtu, saved with v0.7.0, opens and optimizes again @pipeline", async ({
  page,
}) => {
  const file = "topopt-mbb-beam.vtu";
  await gotoApp(page);
  await page.locator('input[type="file"][accept=".vtu,.zip"]').setInputFiles({
    name: file,
    mimeType: "application/xml",
    buffer: gunzipSync(readFileSync(join(FIXTURES, `${file}.gz`))),
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as Store).__kofemStore.getState().nodes.length,
      ),
    )
    .toBe(2225);
  await openTree(page, "topopt");
  // The settings the v0.7.0 file carries, restored as saved.
  await expect(page.getByLabel("Volume frac.", { exact: true })).toHaveValue(
    "0.5",
  );
  await expect(page.getByLabel("Filter r_min", { exact: true })).toHaveValue(
    "10",
  );
  const run = page.getByRole("button", { name: /Run optimization/ });
  await expect(run).toBeEnabled();
  await run.click();
  const failed = page.getByText(/^Optimization error:/);
  const final = page.getByTestId("topopt-final-compliance");
  await expect
    .poll(async () => {
      if (await failed.isVisible()) return await failed.textContent();
      return (await final.count()) === 1;
    })
    .toBe(true);
  const compliance = Number(await final.getAttribute("data-value"));
  console.log(
    `[saved-analysis] ${JSON.stringify({
      file,
      compliance: { v070: MBB_COMPLIANCE_V070, now: compliance },
      changeCompliance: change(compliance, MBB_COMPLIANCE_V070),
    })}`,
  );
  // Solid SIMP is untouched since v0.7.0: the same run, the same compliance.
  expect(Math.abs(change(compliance, MBB_COMPLIANCE_V070))).toBeLessThan(1e-9);
});
