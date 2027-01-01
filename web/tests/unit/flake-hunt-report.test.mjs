// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-672: a red nightly flake hunt is reported on the commit it tested
// (scripts/report-flake-hunt.mjs), here against a fake GitHub.

import { expect, test } from "bun:test";
import { reportFlakeHunt } from "../../../scripts/report-flake-hunt.mjs";

const API = "https://api.github.test";
const REPO = "owner/app";
const RUN = `/repos/${REPO}/actions/runs/40`;
const SHA = "0123456789abcdef0123456789abcdef01234567";

const SUMMARY = `  2 failed
    [pipeline] › tests/a.spec.ts:7:3 › rebuilds by hand @pipeline 
    [pipeline] › tests/a.spec.ts:7:3 › rebuilds by hand @pipeline 
  1 interrupted
    [pipeline] › tests/b.spec.ts:1:1 › was stopped @pipeline 
  565 passed (1.3h)`;

const night = (id, conclusion) => ({
  id,
  conclusion,
  created_at: `2026-12-${id - 10}T02:23:00Z`,
});

const runPages = (runs) => ({
  [`/repos/${REPO}/actions/workflows/7/runs?event=schedule&per_page=100&page=1`]:
    { workflow_runs: runs },
});

const ROUTES = {
  [RUN]: {
    ...night(40, null),
    workflow_id: 7,
    head_sha: SHA,
    html_url: "https://github.test/run/40",
  },
  [`${RUN}/jobs?per_page=100`]: {
    jobs: [
      { id: 1, name: "Repeat (pipeline)", conclusion: "failure" },
      { id: 2, name: "Repeat (ui)", conclusion: "success" },
      { id: 3, name: "Repeat (setup)", conclusion: "failure" },
      { id: 4, name: "Report", conclusion: null },
    ],
  },
  [`/repos/${REPO}/check-runs/1/annotations?per_page=100`]: [
    { annotation_level: "failure", title: "", message: "exit code 1" },
    {
      annotation_level: "notice",
      title: "🎭 Playwright Run Summary",
      message: SUMMARY,
    },
  ],
  [`/repos/${REPO}/check-runs/3/annotations?per_page=100`]: [
    {
      annotation_level: "failure",
      title: "No published engine",
      message: "No engine release exists, so no test ran.",
    },
  ],
  ...runPages([
    night(40, null),
    night(39, "failure"),
    night(38, "cancelled"),
    night(37, "success"),
    night(36, "failure"),
  ]),
};

// A fake GitHub: answers the URLs in `routes`, 404 for anything else, and
// keeps what is posted to it.
function fakeGitHub(routes = ROUTES) {
  const posted = [];
  const fetch = async (url, { method = "GET", body } = {}) => {
    const path = url.slice(API.length);
    if (method === "POST") {
      posted.push({ path, body: JSON.parse(body).body });
      return Response.json({ html_url: "https://github.test/comment" });
    }
    return path in routes
      ? Response.json(routes[path])
      : new Response("Not Found", { status: 404 });
  };
  return { fetch, posted };
}

const report = (github, options) =>
  reportFlakeHunt({
    api: API,
    repo: REPO,
    runId: "40",
    token: "token",
    notify: "maintainer",
    fetch: github.fetch,
    ...options,
  });

test("the commit the night tested gets one comment that names the maintainer", async () => {
  const github = fakeGitHub();
  const { url } = await report(github);
  expect(url).toBe("https://github.test/comment");
  expect(github.posted).toHaveLength(1);
  expect(github.posted[0].path).toBe(`/repos/${REPO}/commits/${SHA}/comments`);
  expect(github.posted[0].body).toStartWith("@maintainer ");
  expect(github.posted[0].body).toContain("https://github.test/run/40");
});

test("it counts the nights since the last green one", async () => {
  const { body } = await report(fakeGitHub());
  expect(body).toContain("3 nights in a row, since 28 December 2026");
});

test("a first red night says so", async () => {
  const { body } = await report(
    fakeGitHub({
      ...ROUTES,
      ...runPages([night(40, null), night(39, "success")]),
    }),
  );
  expect(body).toContain("The night before was green.");
});

test("it lists each failed test once, with how often it failed", async () => {
  const { body } = await report(fakeGitHub());
  const row =
    "| 2 | `[pipeline] › tests/a.spec.ts:7:3 › rebuilds by hand @pipeline` |";
  expect(body.split(row)).toHaveLength(2);
  expect(body).not.toContain("was stopped");
});

test("a job that failed before its tests is listed with its error", async () => {
  const { body } = await report(fakeGitHub());
  expect(body).toContain(
    "- `Repeat (setup)`: `No published engine: No engine release exists, so no test ran.`",
  );
  expect(body).not.toContain("- `Repeat (pipeline)`");
});

test("nothing outside code mentions anyone but the maintainer", async () => {
  const { body } = await report(fakeGitHub());
  const prose = body.replace(/`[^`]*`/g, "");
  expect(prose.match(/@[\w-]+/g)).toEqual(["@maintainer"]);
});

test("a dry run posts nothing", async () => {
  const github = fakeGitHub();
  const { body, url } = await report(github, { dryRun: true });
  expect(body).toContain("rebuilds by hand");
  expect(url).toBeNull();
  expect(github.posted).toEqual([]);
});

test("a refused request fails the report", async () => {
  await expect(report(fakeGitHub({}))).rejects.toThrow("404");
});
