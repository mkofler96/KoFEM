// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

//   node scripts/report-flake-hunt.mjs             comment on the tested commit
//   node scripts/report-flake-hunt.mjs --dry-run   print the comment only
//
// Reports a red nightly flake hunt (.github/workflows/flake-hunt.yml) to the
// maintainer. GitHub mails the result of a scheduled run only to whoever last
// edited its schedule, and twelve red nights went unseen (KOF-672):
// https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs
// A comment that mentions someone notifies them. It goes on the commit the
// night tested, as GitHub issues are for user reports only (AGENTS.md).

import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The notice Playwright's GitHub reporter leaves on each job.
const SUMMARY_TITLE = "Playwright Run Summary";

// As code, so that the @pipeline in a test's title mentions nobody.
const code = (text) =>
  `\`${text.replaceAll("`", "'").replace(/\s+/g, " ").trim()}\``;

// The tests below "n failed" in a run summary, one entry per failure.
function failedTests(summary) {
  const failed = [];
  let inFailed = false;
  for (const line of summary.split("\n")) {
    const heading = /^ {2}\d+ (.+)$/.exec(line);
    if (heading) inFailed = heading[1] === "failed";
    else if (inFailed && line.trim() !== "") failed.push(line.trim());
  }
  return failed;
}

const date = (iso) =>
  new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** Comments on the commit that run `runId` tested, and returns the comment. */
export async function reportFlakeHunt({
  api,
  repo,
  runId,
  token,
  notify,
  dryRun = false,
  fetch = globalThis.fetch,
}) {
  const request = async (path, init) => {
    const response = await fetch(`${api}/repos/${repo}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok)
      throw new Error(
        `GitHub answered ${response.status} for ${path}: ${await response.text()}`,
      );
    return response.json();
  };

  const run = await request(`/actions/runs/${runId}`);

  // The red nights up to this one, newest first.
  const red = [run];
  let green = false;
  for (let page = 1; !green; page++) {
    const { workflow_runs: nights } = await request(
      `/actions/workflows/${run.workflow_id}/runs?event=schedule&per_page=100&page=${page}`,
    );
    for (const night of nights) {
      if (night.created_at >= run.created_at) continue;
      green = night.conclusion === "success";
      if (green) break;
      red.push(night);
    }
    if (nights.length < 100) break;
  }

  const { jobs } = await request(`/actions/runs/${runId}/jobs?per_page=100`);
  const failures = new Map();
  const broken = [];
  for (const job of jobs) {
    // This report is a job of the run too, and has no conclusion yet.
    if (job.conclusion === null || job.conclusion === "success") continue;
    const annotations = await request(
      `/check-runs/${job.id}/annotations?per_page=100`,
    );
    const failed = annotations
      .filter((a) => a.title?.includes(SUMMARY_TITLE))
      .flatMap((a) => failedTests(a.message));
    for (const title of failed)
      failures.set(title, (failures.get(title) ?? 0) + 1);
    if (failed.length > 0) continue;
    const errors = annotations
      .filter((a) => a.annotation_level === "failure")
      .map((a) => (a.title ? `${a.title}: ${a.message}` : a.message));
    broken.push(
      `- ${code(job.name)}: ${code(errors.join(" ") || job.conclusion)}`,
    );
  }

  const streak =
    red.length === 1
      ? "The night before was green."
      : `It has been red ${red.length} nights in a row, since ${date(red.at(-1).created_at)}.`;
  const rows = [...failures]
    .sort((a, b) => b[1] - a[1])
    .map(([title, count]) => `| ${count} | ${code(title)} |`);
  const body = [
    `@${notify} the nightly flake hunt is red on this commit. ${streak} [Open the run](${run.html_url})`,
    ...(rows.length > 0
      ? [["| Failures | Test |", "| ---: | --- |", ...rows].join("\n")]
      : []),
    ...(broken.length > 0
      ? [["Jobs that failed without a failed test:", "", ...broken].join("\n")]
      : []),
  ].join("\n\n");

  if (dryRun) return { body, url: null };
  const comment = await request(`/commits/${run.head_sha}/comments`, {
    method: "POST",
    body: JSON.stringify({ body }),
  });
  return { body, url: comment.html_url };
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { body, url } = await reportFlakeHunt({
    api: required("GITHUB_API_URL"),
    repo: required("GITHUB_REPOSITORY"),
    runId: required("GITHUB_RUN_ID"),
    token: required("GITHUB_TOKEN"),
    notify: required("GITHUB_REPOSITORY_OWNER"),
    dryRun: process.argv.includes("--dry-run"),
  });
  console.log(body);
  if (url) console.log(`\nPosted: ${url}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${body}\n`);
}
