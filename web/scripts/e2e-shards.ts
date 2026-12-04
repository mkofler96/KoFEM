// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Cuts a browser project into CI shards of equal recorded cost: each test,
// longest first, goes to the shard with the least work so far (the LPT rule of
// R. L. Graham, "Bounds on multiprocessing timing anomalies", SIAM J. Appl.
// Math. 17 (1969) 416-429; closed, publisher only). A test with no recorded
// duration is estimated at the median of its file's recorded tests.
//
//   bun scripts/e2e-shards.ts plan --project pipeline --shard 1/2 --out list.txt
//   bun scripts/e2e-shards.ts record <browser job log>...
//
// A job log is the text of one "Browser tests" job of a CI run:
// `gh api repos/mkofler96/KoFEM/actions/jobs/<job id>/logs`.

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
  titlePath: string[];
};

export type Durations = Record<string, number>;

export type Shard = {
  tests: ListedTest[];
  seconds: number;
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

// The parts of a `playwright test --list --reporter=json` report read here.
type ReportSpec = { title: string; tests: { projectName: string }[] };
type ReportSuite = {
  title: string;
  file?: string;
  specs?: ReportSpec[];
  suites?: ReportSuite[];
};
export type Report = { suites: ReportSuite[] };

// The tests of a --list report, in order.
export function listedTests(report: Report): ListedTest[] {
  const tests: ListedTest[] = [];
  const walk = (suite: ReportSuite, file: string, titles: string[]) => {
    for (const spec of suite.specs ?? []) {
      for (const run of spec.tests) {
        tests.push({
          project: run.projectName,
          file,
          titlePath: [...titles, spec.title],
        });
      }
    }
    for (const child of suite.suites ?? []) {
      walk(child, file, [...titles, child.title]);
    }
  };
  for (const fileSuite of report.suites) {
    if (!fileSuite.file) {
      throw new Error(`Report suite "${fileSuite.title}" names no file.`);
    }
    walk(fileSuite, fileSuite.file, []);
  }
  return tests;
}

// A finished test as the list reporter writes it, e.g.
// `  ✓   26 [pipeline] › tests/a.spec.ts:134:1 › title (retry #1) (4.5s)`.
const FINISHED =
  /[✓✘]\s+\d+ \[([^\]]+)\] › tests\/([^:]+):\d+:\d+ › (.*?)(?: \(retry #\d+\))? \((\d+(?:\.\d+)?)(ms|s|m|h)\)\s*$/u;
const UNIT_SECONDS = { ms: 0.001, s: 1, m: 60, h: 3600 } as const;

// Seconds of each test's last attempt in one job log: the attempt that
// decided it, where a failed first attempt may have run to its budget.
export function durationsFromLog(log: string): Durations {
  const durations: Durations = {};
  for (const line of log.split("\n")) {
    const match = FINISHED.exec(line.replace(/\u001b\[[0-9;]*m/gu, ""));
    if (!match) continue;
    const [, project, file, titles, value, unit] = match;
    durations[`[${project}] ${SEPARATOR} ${file} ${SEPARATOR} ${titles}`] =
      Number(value) * UNIT_SECONDS[unit as keyof typeof UNIT_SECONDS];
  }
  return durations;
}

// The mean over the logs that ran each test, in whole seconds of at least 1.
export function averageDurations(logs: Durations[]): Durations {
  const runs = new Map<string, number[]>();
  for (const log of logs) {
    for (const [key, seconds] of Object.entries(log)) {
      runs.set(key, [...(runs.get(key) ?? []), seconds]);
    }
  }
  if (runs.size === 0) {
    throw new Error("The logs hold no test durations.");
  }
  return Object.fromEntries(
    [...runs.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, values]) => {
        const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
        return [key, Math.max(1, Math.round(mean))];
      }),
  );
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
  if (files.length === 0) throw new Error("Name the job logs to record.");
  const durations = averageDurations(
    files.map((file) => durationsFromLog(readFileSync(file, "utf8"))),
  );
  writeFileSync(DURATIONS_FILE, `${JSON.stringify(durations, null, 2)}\n`);
  console.log(
    `Recorded ${Object.keys(durations).length} tests from ${files.length} logs in ${DURATIONS_FILE}.`,
  );
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "plan") plan(args);
  else if (command === "record") record(args);
  else {
    throw new Error(
      "Usage: e2e-shards.ts plan --project <p> --shard <i>/<n> --out <file> | record <job log>...",
    );
  }
}
