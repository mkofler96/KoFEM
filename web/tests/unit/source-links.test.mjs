// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The example and Theory Guide pages link KoFEM's own source on GitHub
// (KOF-634). A link to `main` dies whenever a file is newer than the last
// promotion, and a link to a pinned commit dies when that commit is a
// squash-merged pull request's and GitHub drops it, or never had the file.
// So every such link names the commit the site is built from, a placeholder
// the build fills in, and points at a file that exists. A cited line is held
// as its text and numbered by the build: a committed line number goes stale
// whenever another change moves the line, and the theory check then fails on
// develop for a page no one touched. These tests read the committed HTML.

import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILD_COMMIT,
  LINE_OF,
  REPO_URL,
  buildCommit,
  readSourceLineIndex,
  sourceLine,
  sourceLineIndex,
  sourceUrl,
  withBuildSource,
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
  `${REPO_URL.replaceAll(".", "\\.")}/(blob|tree)/([^/"#]+)/?([^"#]*)(?:#(?:L(\\d+)|${LINE_OF}([^"]*)))?`,
  "g",
);

const links = pages.flatMap((page) =>
  [...readFileSync(resolve(web, page), "utf8").matchAll(LINK)].map(
    ([url, kind, ref, path, line, cited]) => ({
      page,
      url,
      kind,
      ref,
      path,
      line,
      anchor: cited === undefined ? undefined : decodeURIComponent(cited),
    }),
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

  test("point at a file the tree has", () => {
    const missing = links
      .filter(({ path }) => !existsSync(resolve(repo, path)))
      .map(({ page, url }) => `${page}: ${url} (no such file)`);
    expect(missing).toEqual([]);
  });

  test("cite a line by its text, never by its number", () => {
    const numbered = links
      .filter(({ line }) => line !== undefined)
      .map(({ page, url }) => `${page}: ${url}`);
    expect(numbered).toEqual([]);
  });

  test("cite a text that names one line of its file", () => {
    const unresolved = links.flatMap(({ page, path, anchor }) => {
      if (anchor === undefined) return [];
      try {
        sourceLine(path, anchor);
        return [];
      } catch (error) {
        return [`${page}: ${String(error)}`];
      }
    });
    expect(unresolved).toEqual([]);
  });
});

describe("the build fills in its commit and the cited lines", () => {
  const cited = `<a href="${REPO_URL}/blob/${BUILD_COMMIT}/a.rs#${LINE_OF}pub%20fn%20a(">a</a>`;

  test("every placeholder becomes the commit, every cited text its line", () => {
    const html = `${cited} <a href="${REPO_URL}/tree/${BUILD_COMMIT}/examples">b</a>`;
    expect(
      withBuildSource(html, "1a2b3c4", { "a.rs": { "pub fn a(": 3 } }),
    ).toBe(
      `<a href="${REPO_URL}/blob/1a2b3c4/a.rs#L3">a</a> <a href="${REPO_URL}/tree/1a2b3c4/examples">b</a>`,
    );
  });

  test("refuses something that is not a commit hash", () => {
    expect(() => withBuildSource("x", "local", {})).toThrow(
      "Not a commit hash",
    );
  });

  test("refuses a cited text the line index does not hold", () => {
    expect(() =>
      withBuildSource(cited, "1a2b3c4", { "a.rs": { "pub fn b(": 3 } }),
    ).toThrow('a.rs: no line for "pub fn a("');
  });

  test("numbers a cited text at the line the tree has it on", () => {
    const anchor = "export const BUILD_COMMIT";
    const html = `<a href="${sourceUrl("web/source-links.mjs", anchor)}">a</a>`;
    expect(sourceLineIndex([html])).toEqual({
      "web/source-links.mjs": {
        [anchor]: sourceLine("web/source-links.mjs", anchor),
      },
    });
  });

  test("a cited text with quotes, spaces and # survives the page", () => {
    const anchor = `const LINE_OF = "__KOFEM_LINE_OF__";`;
    const url = sourceUrl("web/source-links.mjs", anchor);
    expect(url).not.toMatch(/["' <>]/);
    const html = `<a href="${url}">a</a><a href='${url}'>b</a>`;
    const line = sourceLine("web/source-links.mjs", anchor);
    expect(withBuildSource(html, "1a2b3c4", sourceLineIndex([html]))).toBe(
      `<a href="${REPO_URL}/blob/1a2b3c4/web/source-links.mjs#L${line}">a</a><a href='${REPO_URL}/blob/1a2b3c4/web/source-links.mjs#L${line}'>b</a>`,
    );
  });

  test("a build without its line index says how to write it", () => {
    expect(() =>
      readSourceLineIndex(resolve(web, "no-such-source-lines.json")),
    ).toThrow("bun run source:lines");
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
