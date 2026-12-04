// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// CI shards of the browser suite cut by recorded cost (KOF-566). Playwright's
// own --shard cuts the test list into runs of equal count, so the slow
// examples-by-hand cases, listed next to each other, all land in one shard.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  DURATIONS_FILE,
  durationsFromReport,
  listedTests,
  planShards,
  testKey,
  testListFile,
  type ListedTest,
} from "../../scripts/e2e-shards";

function t(file: string, ...titlePath: string[]): ListedTest {
  return { project: "pipeline", file, titlePath };
}

const slow = ["a", "b", "c", "d"].map((id) =>
  t("examples-by-hand.spec.ts", `${id} rebuilt by hand`),
);
const quick = Array.from({ length: 8 }, (_, i) =>
  t("zoom.spec.ts", `quick ${i}`),
);

function seconds(tests: ListedTest[], durations: Record<string, number>) {
  return tests.reduce((sum, test) => sum + (durations[testKey(test)] ?? 0), 0);
}

describe("planShards", () => {
  const durations: Record<string, number> = {};
  for (const test of slow) durations[testKey(test)] = 60;
  for (const test of quick) durations[testKey(test)] = 5;

  test("splits adjacent slow tests across shards, by cost, not count", () => {
    const plan = planShards([...slow, ...quick], durations, 2);
    expect(plan.map((shard) => seconds(shard.tests, durations))).toEqual([
      140, 140,
    ]);
    for (const shard of plan) {
      expect(shard.tests.filter((test) => slow.includes(test)).length).toBe(2);
    }
  });

  test("runs every test in exactly one shard", () => {
    const all = [...slow, ...quick];
    const plan = planShards(all, durations, 3);
    const planned = plan.flatMap((shard) => shard.tests.map(testKey));
    expect(planned.sort()).toEqual(all.map(testKey).sort());
  });

  test("keeps each shard in the listed order", () => {
    const all = [...slow, ...quick];
    for (const shard of planShards(all, durations, 2)) {
      const positions = shard.tests.map((test) => all.indexOf(test));
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
  });

  test("estimates an unrecorded test from its own file's recorded tests", () => {
    const added = t("examples-by-hand.spec.ts", "e rebuilt by hand");
    const plan = planShards([...slow, added, ...quick], durations, 2);
    const shard = plan.find((s) => s.tests.includes(added));
    expect(shard?.estimated).toEqual([testKey(added)]);
    // Estimated at 60 s like its neighbours: five slow tests and eight quick
    // ones cut 180 against 160 s.
    expect(plan.map((s) => s.seconds).sort()).toEqual([160, 180]);
  });

  test("refuses a project with no recorded durations", () => {
    expect(() => planShards(quick, {}, 2)).toThrow(/no recorded durations/);
  });

  test("refuses a shard count below one", () => {
    expect(() => planShards(quick, durations, 0)).toThrow(/shard count/);
  });
});

describe("testListFile", () => {
  test("names each test by project, file and title path", () => {
    expect(testListFile([t("a.spec.ts", "on a phone", "opens")])).toBe(
      "[pipeline] › a.spec.ts › on a phone › opens\n",
    );
  });

  test("refuses a title that Playwright would split", () => {
    expect(() => testListFile([t("a.spec.ts", "x › y")])).toThrow(/›/u);
  });
});

describe("Playwright JSON reports", () => {
  const report = {
    suites: [
      {
        title: "a.spec.ts",
        file: "a.spec.ts",
        specs: [
          {
            title: "top",
            tests: [
              {
                projectName: "pipeline",
                results: [{ duration: 12_400 }, { duration: 8_000 }],
              },
            ],
          },
        ],
        suites: [
          {
            title: "on a phone",
            file: "a.spec.ts",
            specs: [
              {
                title: "opens",
                tests: [{ projectName: "ui", results: [{ duration: 300 }] }],
              },
            ],
            suites: [],
          },
        ],
      },
    ],
  };

  test("lists the tests of a --list report", () => {
    expect(listedTests(report)).toEqual([
      t("a.spec.ts", "top"),
      { project: "ui", file: "a.spec.ts", titlePath: ["on a phone", "opens"] },
    ]);
  });

  test("records the last attempt of each test, in whole seconds of at least 1", () => {
    expect(durationsFromReport(report)).toEqual({
      "[pipeline] › a.spec.ts › top": 8,
      "[ui] › a.spec.ts › on a phone › opens": 1,
    });
  });
});

test("the recorded durations cover both browser projects", () => {
  const durations = JSON.parse(readFileSync(DURATIONS_FILE, "utf8")) as Record<
    string,
    number
  >;
  const keys = Object.keys(durations);
  for (const project of ["ui", "pipeline"]) {
    expect(keys.some((key) => key.startsWith(`[${project}] › `))).toBe(true);
  }
});
