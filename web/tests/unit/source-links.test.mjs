// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The example and Theory Guide pages link KoFEM's own source on GitHub
// (KOF-634). A link to `main` dies whenever a file is newer than the last
// promotion, and a link to a pinned commit dies when that commit is a
// squash-merged pull request's and GitHub drops it, or never had the file.
// So every such link names the commit the site is built from, a placeholder
// the build fills in, and points at a file, and a line, that exist in the
// tree the pages were generated from. CI fails when a committed page no
// longer matches its generator, so these tests read the committed HTML.

import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILD_COMMIT,
  REPO_URL,
  buildCommit,
  sourceLine,
  withBuildCommit,
} from "../../source-links.mjs";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const repo = resolve(web, "..");

const pages = ["examples", "theory"].flatMap((dir) =>
  readdirSync(resolve(web, dir), { recursive: true })
    .map(String)
    .filter((file) => file.endsWith("index.html"))
    .map((file) => `${dir}/${file}`),
);

const LINK = new RegExp(
  `${REPO_URL.replaceAll(".", "\\.")}/(blob|tree)/([^/"#]+)/?([^"#]*)(?:#L(\\d+))?`,
  "g",
);

const links = pages.flatMap((page) =>
  [...readFileSync(resolve(web, page), "utf8").matchAll(LINK)].map(
    ([url, kind, ref, path, line]) => ({ page, url, kind, ref, path, line }),
  ),
);

// Why a pinned link is dead or will die, for the failure message.
function pinnedProblem({ ref, path }) {
  const has = (spec) => {
    try {
      execFileSync("git", ["cat-file", "-e", spec], {
        cwd: repo,
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };
  if (ref === "main" || ref === "develop")
    return `a branch: dead whenever the file is newer than ${ref}`;
  if (!has(`${ref}^{commit}`)) return "a commit this clone does not have";
  if (path && !has(`${ref}:${path}`)) return "a commit that lacks the file";
  return "a pinned commit: its lines go stale, and GitHub drops a squash-merged branch's commits";
}

describe("links to KoFEM's source on the example and theory pages", () => {
  test("the pages link some source", () => {
    expect(links.length).toBeGreaterThan(100);
  });

  test("name the commit the site is built from", () => {
    const pinned = links
      .filter((link) => link.ref !== BUILD_COMMIT)
      .map((link) => `${link.page}: ${link.url} (${pinnedProblem(link)})`);
    expect(pinned).toEqual([]);
  });

  test("point at a file and a line the generated tree has", () => {
    const missing = links.flatMap(({ page, url, kind, path, line }) => {
      const file = resolve(repo, path);
      if (!existsSync(file)) return [`${page}: ${url} (no such file)`];
      if (kind === "tree" || line === undefined) return [];
      const lines = readFileSync(file, "utf8").split("\n").length;
      return Number(line) <= lines
        ? []
        : [`${page}: ${url} (the file has ${lines} lines)`];
    });
    expect(missing).toEqual([]);
  });
});

describe("the build fills in its commit", () => {
  test("every placeholder becomes the commit", () => {
    const html = `<a href="${REPO_URL}/blob/${BUILD_COMMIT}/a.rs#L3">a</a> <a href="${REPO_URL}/tree/${BUILD_COMMIT}/examples">b</a>`;
    expect(withBuildCommit(html, "1a2b3c4")).toBe(
      `<a href="${REPO_URL}/blob/1a2b3c4/a.rs#L3">a</a> <a href="${REPO_URL}/tree/1a2b3c4/examples">b</a>`,
    );
  });

  test("refuses something that is not a commit hash", () => {
    expect(() => withBuildCommit("x", "local")).toThrow("Not a commit hash");
  });

  test("a checkout builds at its HEAD", () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    expect(buildCommit({})).toBe(head);
  });
});

describe("a cited line is found by its text", () => {
  test("the one line that holds the text", () => {
    expect(
      sourceLine("web/source-links.mjs", "export const BUILD_COMMIT"),
    ).toBe(
      readFileSync(resolve(web, "source-links.mjs"), "utf8")
        .split("\n")
        .findIndex((line) => line.startsWith("export const BUILD_COMMIT")) + 1,
    );
  });

  test("refuses a text that names no line, or several", () => {
    expect(() =>
      sourceLine("web/source-links.mjs", "no such text here"),
    ).toThrow("no line");
    expect(() => sourceLine("web/source-links.mjs", "export const")).toThrow(
      "lines",
    );
  });
});
