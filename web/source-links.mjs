// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Links from the example and Theory Guide pages to KoFEM's own source on
// GitHub (KOF-634). They name the commit the site is built from, so the code a
// page cites is the code that site runs: a link to `main` is dead until the
// next promotion, and a pinned commit goes stale or, as a squash-merged pull
// request's, disappears. The pages are committed, so they hold BUILD_COMMIT
// and the build fills it in (vite.config.ts).
//
// A cited line is named by its text, and the committed page holds that text,
// not a line number: a number in a committed page goes stale whenever any
// change moves the line, so two pull requests that pass alone break develop
// together. The build numbers each text from a line index of the tree it is
// built from (source-lines.json, written by `bun run source:lines`), and CI
// checks that every cited text names one line
// (tests/unit/source-links.test.mjs).

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const REPO_URL = "https://github.com/mkofler96/KoFEM";
export const BUILD_COMMIT = "__KOFEM_BUILD_COMMIT__";
/** Starts the fragment of a link that cites a line by its text. */
export const LINE_OF = "__KOFEM_LINE_OF__";

const root = fileURLToPath(new URL("../", import.meta.url));
const web = fileURLToPath(new URL("./", import.meta.url));

/** The line index the build numbers cited lines from. */
export const SOURCE_LINES = `${web}source-lines.json`;

// The pages that cite KoFEM's source, relative to web/.
const CITING_DIRS = ["examples", "theory"];

/** The one line of `path` (from the repository root) that contains `anchor`. */
export function sourceLine(path, anchor) {
  if (typeof anchor !== "string")
    throw new Error(
      `${path}: cite a line by its text, not ${JSON.stringify(anchor)}`,
    );
  const lines = readFileSync(`${root}${path}`, "utf8").split("\n");
  const hits = lines.flatMap((line, i) =>
    line.includes(anchor) ? [i + 1] : [],
  );
  if (hits.length !== 1)
    throw new Error(
      `${path}: ${hits.length === 0 ? "no line" : `${hits.length} lines (${hits.join(", ")})`} contain ${JSON.stringify(anchor)}; cite a text that names one line`,
    );
  return hits[0];
}

// encodeURIComponent leaves ' as it is, and a page may quote an href with it.
const encodeAnchor = (anchor) =>
  encodeURIComponent(anchor).replaceAll("'", "%27");

const CITED_LINE = new RegExp(
  `(/blob/${BUILD_COMMIT}/)([^"'#\\s<>]+)#${LINE_OF}([^"'\\s<>]*)`,
  "g",
);

/**
 * A file of the repository at the build's commit, at the line `anchor` names.
 * The text must name one line now, so a page is never generated with a
 * citation the build cannot number.
 */
export function sourceUrl(path, anchor) {
  const file = `${REPO_URL}/blob/${BUILD_COMMIT}/${path}`;
  if (anchor === undefined) return file;
  sourceLine(path, anchor);
  return `${file}#${LINE_OF}${encodeAnchor(anchor)}`;
}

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

/** The line of every text the pages `htmls` cite, by file: { path: { text: line } }. */
export function sourceLineIndex(htmls) {
  const index = {};
  for (const html of htmls)
    for (const [, , path, cited] of html.matchAll(CITED_LINE)) {
      const anchor = decodeURIComponent(cited);
      index[path] ??= {};
      index[path][anchor] ??= sourceLine(path, anchor);
    }
  return index;
}

/** Every page under web/examples and web/theory, as HTML. */
export function citingPages() {
  return CITING_DIRS.flatMap((dir) =>
    readdirSync(`${web}${dir}`, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".html"))
      .map((file) => readFileSync(`${web}${dir}/${file}`, "utf8")),
  );
}

/** The line index `bun run source:lines` wrote. */
export function readSourceLineIndex(file = SOURCE_LINES) {
  if (!existsSync(file))
    throw new Error(
      `${file} is missing: the site numbers the source lines its pages cite from it. Write it with bun run source:lines (in web/, from a checkout of the repository).`,
    );
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * A page with its source links pointing at `commit`, each cited text at its
 * line in `index` (sourceLineIndex).
 */
export function withBuildSource(html, commit, index) {
  if (!/^[0-9a-f]{7,40}$/.test(commit))
    throw new Error(`Not a commit hash: ${JSON.stringify(commit)}`);
  return html
    .replace(CITED_LINE, (_match, blob, path, cited) => {
      const anchor = decodeURIComponent(cited);
      const line = index[path]?.[anchor];
      if (line === undefined)
        throw new Error(
          `${path}: no line for ${JSON.stringify(anchor)} in the source line index; write it again with bun run source:lines`,
        );
      return `${blob}${path}#L${line}`;
    })
    .replaceAll(BUILD_COMMIT, commit);
}
