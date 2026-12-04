// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// CI shards of the browser suite, cut by what the tests cost (KOF-566).
//
// Playwright's --shard cuts the ordered test list into runs of equal count.
// Tests of one file are listed together, so the slow ones of a parameterised
// spec (every examples-by-hand case solves a real model) all land in one
// shard, and each new example makes that shard longer. This script instead
// assigns each test to the shard with the least work so far, longest test
// first (Graham's LPT rule: R. L. Graham, "Bounds on multiprocessing timing
// anomalies", SIAM J. Appl. Math. 17 (1969) 416-429), using the durations
// recorded in tests/e2e-durations.json. A test with no recorded duration is
// estimated at the median of its file's recorded tests (else the project's),
// so a new example is counted as the slow test it is. The shard is handed to
// Playwright as a --test-list.
//
//   just test-e2e-shard pipeline 1 2
//   bun scripts/e2e-shards.ts plan --project pipeline --shard 1/2 --out list.txt
//
// Refresh the recorded durations from the JSON reports of a CI run's browser
// jobs (artifacts playwright-<project>-<shard>, file playwright-results/report.json),
// all four of them, so no test is left out:
//
//   gh run download <run-id> -p 'playwright-*' -D /tmp/e2e
//   bun scripts/e2e-shards.ts record /tmp/e2e/*/playwright-results/report.json
//
// TypeScript, not Rust: this runs before the browser suite, beside
// Playwright, and loads neither WebAssembly module.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const DURATIONS_FILE = fileURLToPath(
  new URL("../tests/e2e-durations.json", import.meta.url),
);

// Playwright's --test-list separates project, file and titles with this.
const SEPARATOR = "›";

export type ListedTest = {
  project: string;
  // Relative to the Playwright test directory (web/tests).
  file: string;
  // Describe titles, then the test's own title.
  titlePath: string[];
};

export type Durations = Record<string, number>;

export type Shard = {
  tests: ListedTest[];
  // Recorded plus estimated seconds of the shard's tests.
  seconds: number;
  // Keys of the tests whose cost was estimated, not recorded.
  estimated: string[];
};

export function testKey(test: ListedTest): string {
  return [`[${test.project}]`, test.file, ...test.titlePath].join(
    ` ${SEPARATOR} `,
  );
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function costs(
  tests: ListedTest[],
  durations: Durations,
): { seconds: number[]; estimated: boolean[] } {
  const byFile = new Map<string, number[]>();
  const byProject = new Map<string, number[]>();
  for (const test of tests) {
    const recorded = durations[testKey(test)];
    if (recorded === undefined) continue;
    const file = `${test.project}\n${test.file}`;
    byFile.set(file, [...(byFile.get(file) ?? []), recorded]);
    byProject.set(test.project, [
      ...(byProject.get(test.project) ?? []),
      recorded,
    ]);
  }
  const seconds: number[] = [];
  const estimated: boolean[] = [];
  for (const test of tests) {
    const recorded = durations[testKey(test)];
    if (recorded !== undefined) {
      seconds.push(recorded);
      estimated.push(false);
      continue;
    }
    const sample =
      byFile.get(`${test.project}\n${test.file}`) ??
      byProject.get(test.project);
    if (!sample) {
      throw new Error(
        `Project "${test.project}" has no recorded durations in ${DURATIONS_FILE}; record them from a CI run (see scripts/e2e-shards.ts).`,
      );
    }
    seconds.push(median(sample));
    estimated.push(true);
  }
  return { seconds, estimated };
}

// Longest test first, each to the shard with the least work so far (the
// lowest-numbered one on a tie), so the plan is the same on every runner.
// Each shard keeps the listed order.
export function planShards(
  tests: ListedTest[],
  durations: Durations,
  total: number,
): Shard[] {
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(
      `The shard count must be a whole number of at least 1, not ${total}.`,
    );
  }
  const cost = costs(tests, durations);
  const order = tests
    .map((_, index) => index)
    .sort((a, b) => cost.seconds[b] - cost.seconds[a] || a - b);
  const load = Array<number>(total).fill(0);
  const assigned: number[][] = Array.from({ length: total }, () => []);
  for (const index of order) {
    let target = 0;
    for (let shard = 1; shard < total; shard++) {
      if (load[shard] < load[target]) target = shard;
    }
    load[target] += cost.seconds[index];
    assigned[target].push(index);
  }
  return assigned.map((indices, shard) => {
    const sorted = [...indices].sort((a, b) => a - b);
    return {
      tests: sorted.map((index) => tests[index]),
      seconds: load[shard],
      estimated: sorted
        .filter((index) => cost.estimated[index])
        .map((index) => testKey(tests[index])),
    };
  });
}

export function testListFile(tests: ListedTest[]): string {
  for (const test of tests) {
    for (const part of [test.project, test.file, ...test.titlePath]) {
      if (part.includes(SEPARATOR) || part.trim() !== part || part === "") {
        throw new Error(
          `"${testKey(test)}" cannot be named in a Playwright test list: a title is empty, has a leading or trailing space, or contains "${SEPARATOR}".`,
        );
      }
    }
  }
  return tests.map((test) => `${testKey(test)}\n`).join("");
}

// The parts of a Playwright JSON report this script reads.
type ReportTest = { projectName: string; results?: { duration: number }[] };
type ReportSpec = { title: string; tests: ReportTest[] };
type ReportSuite = {
  title: string;
  file?: string;
  specs?: ReportSpec[];
  suites?: ReportSuite[];
};
export type Report = { suites: ReportSuite[] };

function* reportTests(
  report: Report,
): Generator<{ test: ListedTest; results: { duration: number }[] }> {
  function* walk(
    suite: ReportSuite,
    file: string,
    titles: string[],
  ): Generator<{ test: ListedTest; results: { duration: number }[] }> {
    for (const spec of suite.specs ?? []) {
      for (const run of spec.tests) {
        yield {
          test: {
            project: run.projectName,
            file,
            titlePath: [...titles, spec.title],
          },
          results: run.results ?? [],
        };
      }
    }
    for (const child of suite.suites ?? []) {
      yield* walk(child, file, [...titles, child.title]);
    }
  }
  for (const fileSuite of report.suites) {
    if (!fileSuite.file) {
      throw new Error(`Report suite "${fileSuite.title}" names no file.`);
    }
    yield* walk(fileSuite, fileSuite.file, []);
  }
}

// The tests of a `playwright test --list --reporter=json` report, in order.
export function listedTests(report: Report): ListedTest[] {
  return [...reportTests(report)].map(({ test }) => test);
}

// Seconds of each test's last attempt, the one that decided it: a retried
// test's first attempt may have hung until its budget ran out.
export function durationsFromReport(report: Report): Durations {
  const durations: Durations = {};
  for (const { test, results } of reportTests(report)) {
    const last = results.at(-1);
    if (!last) continue;
    durations[testKey(test)] = Math.max(1, Math.round(last.duration / 1000));
  }
  return durations;
}

function readDurations(): Durations {
  return JSON.parse(readFileSync(DURATIONS_FILE, "utf8")) as Durations;
}

function listProject(project: string): ListedTest[] {
  const listing = spawnSync(
    "bunx",
    ["playwright", "test", "--list", "--reporter=json", `--project=${project}`],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (listing.status !== 0) {
    throw new Error(
      `Listing the "${project}" tests failed:\n${listing.stderr}${listing.stdout}`,
    );
  }
  const tests = listedTests(JSON.parse(listing.stdout) as Report);
  if (tests.length === 0) {
    throw new Error(`Project "${project}" lists no tests.`);
  }
  return tests;
}

function option(args: string[], name: string): string {
  const at = args.indexOf(name);
  const value = at >= 0 ? args[at + 1] : undefined;
  if (value === undefined) throw new Error(`Missing ${name} <value>.`);
  return value;
}

function plan(args: string[]): void {
  const project = option(args, "--project");
  const shardSpec = option(args, "--shard");
  const out = option(args, "--out");
  const match = /^(\d+)\/(\d+)$/.exec(shardSpec);
  if (!match)
    throw new Error(`--shard takes current/total, not "${shardSpec}".`);
  const current = Number(match[1]);
  const total = Number(match[2]);
  if (current < 1 || current > total) {
    throw new Error(`Shard ${current} does not exist among ${total}.`);
  }
  const shards = planShards(listProject(project), readDurations(), total);
  const shard = shards[current - 1];
  writeFileSync(out, testListFile(shard.tests));
  const summary = shards
    .map(
      (s, i) =>
        `${i + 1}: ${s.tests.length} tests, ~${Math.round(s.seconds)} s`,
    )
    .join("; ");
  console.log(`${project} shard ${current}/${total} (${summary})`);
  if (shard.estimated.length > 0) {
    console.log(
      `Estimated, not recorded (${shard.estimated.length}):\n  ${shard.estimated.join("\n  ")}`,
    );
  }
}

function record(files: string[]): void {
  if (files.length === 0) throw new Error("Name the JSON reports to record.");
  const durations: Durations = {};
  for (const file of files) {
    Object.assign(
      durations,
      durationsFromReport(JSON.parse(readFileSync(file, "utf8")) as Report),
    );
  }
  const sorted = Object.fromEntries(
    Object.entries(durations).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  writeFileSync(DURATIONS_FILE, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(
    `Recorded ${Object.keys(sorted).length} tests in ${DURATIONS_FILE}.`,
  );
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "plan") plan(args);
  else if (command === "record") record(args);
  else {
    throw new Error(
      "Usage: e2e-shards.ts plan --project <p> --shard <i>/<n> --out <file> | record <report.json>...",
    );
  }
}
