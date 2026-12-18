// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Links from the example and Theory Guide pages to KoFEM's own source on
// GitHub (KOF-634). They name the commit the site is built from, so the code a
// page cites is the code that site runs: a link to `main` is dead until the
// next promotion, and a pinned commit goes stale or, as a squash-merged pull
// request's, disappears. The pages are committed, so they hold BUILD_COMMIT
// and the build fills it in (vite.config.ts). A cited line is found by its
// text in the tree the page is generated from, never typed as a number: a
// page that cites code which moved is no longer current, and CI says so
// (tests/integration/theory.test.mjs, tests/unit/source-links.test.mjs).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REPO_URL = "https://github.com/mkofler96/KoFEM";
export const BUILD_COMMIT = "__KOFEM_BUILD_COMMIT__";

const root = fileURLToPath(new URL("../", import.meta.url));

/** The one line of `path` (from the repository root) that contains `anchor`. */
export function sourceLine(path, anchor) {
  if (typeof anchor !== "string")
    throw new Error(`${path}: cite a line by its text, not ${JSON.stringify(anchor)}`);
  const lines = readFileSync(`${root}${path}`, "utf8").split("\n");
  const hits = lines.flatMap((line, i) => (line.includes(anchor) ? [i + 1] : []));
  if (hits.length !== 1)
    throw new Error(
      `${path}: ${hits.length === 0 ? "no line" : `${hits.length} lines (${hits.join(", ")})`} contain ${JSON.stringify(anchor)}; cite a text that names one line`,
    );
  return hits[0];
}

/** A file of the repository at the build's commit, at the line `anchor` names. */
export const sourceUrl = (path, anchor) =>
  `${REPO_URL}/blob/${BUILD_COMMIT}/${path}${anchor === undefined ? "" : `#L${sourceLine(path, anchor)}`}`;

/** A folder of the repository at the build's commit. */
export const treeUrl = (path) => `${REPO_URL}/tree/${BUILD_COMMIT}/${path}`;

export const sourceLink = (path, anchor, label) =>
  `<a href="${sourceUrl(path, anchor)}">${label}</a>`;

/**
 * The commit the site is built from: the checkout's HEAD, or, in the Docker
 * build, which has no .git, the short hash that ends VITE_GIT_VERSION
 * (v0.8.0-dev-1a2b3c4, set by CI).
 */
export function buildCommit(env = process.env) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    const stamped = /-([0-9a-f]{7,40})$/.exec(env.VITE_GIT_VERSION ?? "");
    if (stamped) return stamped[1];
    throw new Error(
      "The site links its source at the commit it is built from: build from a git checkout, or set VITE_GIT_VERSION to a version ending in the commit's hash (v0.8.0-local-1a2b3c4).",
    );
  }
}

/** A page with its source links pointing at `commit`. */
export function withBuildCommit(html, commit) {
  if (!/^[0-9a-f]{7,40}$/.test(commit))
    throw new Error(`Not a commit hash: ${JSON.stringify(commit)}`);
  return html.replaceAll(BUILD_COMMIT, commit);
}
