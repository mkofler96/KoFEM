// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { renderNotesPages } from "../../notes/generate.mjs";
import { releases } from "../../notes/releases.mjs";
import { runProgram } from "../support/program.mjs";

test("the generated notes pages and sitemap block are current", async () => {
  const { exitCode, output } = await runProgram("notes/generate.mjs", [
    "--check",
  ]);
  expect(exitCode, output).toBe(0);
});

const release = (version, date) => ({
  version,
  date,
  summary: `Summary of ${version}.`,
  notes: [],
  body: `<h2 id="highlight">Highlight</h2><p>Body of ${version}.</p>`,
});

const pageAt = (pages, path) => {
  const found = pages.find(([file]) => file === path);
  if (!found) throw new Error(`no page ${path}`);
  return found[1];
};

test("an upcoming release is listed first and claims no release date", () => {
  const pages = renderNotesPages([
    release("0.7.0", "2026-11-15"),
    release("0.8.0", null),
  ]);
  const overview = pageAt(pages, "notes/index.html");
  expect(overview.indexOf("KoFEM 0.8.0")).toBeLessThan(
    overview.indexOf("KoFEM 0.7.0"),
  );
  expect(overview).toContain("v0.8.0 · upcoming");

  const upcoming = pageAt(pages, "notes/v0.8.0/index.html");
  expect(upcoming).toContain("Not released yet");
  expect(upcoming).not.toContain("Released <time");
  expect(upcoming).not.toContain("datePublished");
  expect(upcoming).not.toContain("blob/v0.8.0/CHANGELOG.md");

  const released = pageAt(pages, "notes/v0.7.0/index.html");
  expect(released).toContain('Released <time datetime="2026-11-15">');
  expect(released).toContain("blob/v0.7.0/CHANGELOG.md");
});

// v0.1.0 to v0.3.0 were tagged before CHANGELOG.md existed; their entries
// first appear in v0.4.0's.
test("a release whose tag has no CHANGELOG links its section in a later tag's", () => {
  const pages = renderNotesPages([
    { ...release("0.4.0", "2026-10-24") },
    { ...release("0.1.0", "2026-07-05"), changelogTag: "v0.4.0" },
  ]);
  expect(pageAt(pages, "notes/v0.1.0/index.html")).toContain(
    "blob/v0.4.0/CHANGELOG.md#010---2026-07-05",
  );
  expect(pageAt(pages, "notes/v0.4.0/index.html")).toContain(
    'blob/v0.4.0/CHANGELOG.md"',
  );
});

test("only one release can be upcoming", () => {
  expect(() =>
    renderNotesPages([release("0.8.0", null), release("0.9.0", null)]),
  ).toThrow("Release 0.9.0 is upcoming, but so is 0.8.0");
});

const parts = (version) => version.split(".").map(Number);
const isAfter = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((part, k) => part !== y[k]);
  return i >= 0 && x[i] > y[i];
};

// A release PR sets the package version; from then on its notes page must
// carry the release date rather than say it is not released yet.
test("every release up to the package version has a release date", () => {
  const { version } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  for (const notes of releases)
    if (notes.date === null)
      expect(
        isAfter(notes.version, version),
        `the notes of ${notes.version} have no release date, but package.json is at ${version}`,
      ).toBe(true);
  expect(releases.map((notes) => notes.version)).toContain(version);
});
