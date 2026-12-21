// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// docker-entrypoint.d/35-kofem-legal.sh fills in the operator's part of the
// legal pages at container start (KOF-659): the whole Impressum, and the
// contact section of the privacy notice. Who runs a site is deployment data,
// not part of the public source: KOFEM_LEGAL names a folder mounted into the
// container that holds impressum.html and privacy.html. Without it (a
// self-hosted copy) both pages keep their placeholders. With it, a missing,
// empty or unreadable file stops the container, so a lost mount never
// publishes a placeholder.
//
// Each test runs the real script on scratch copies of the pages.

import { spawnSync } from "bun";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(
  new URL("../../docker-entrypoint.d/35-kofem-legal.sh", import.meta.url),
);
const PAGES = {
  impressum: fileURLToPath(
    new URL("../../impressum/index.html", import.meta.url),
  ),
  privacy: fileURLToPath(new URL("../../privacy/index.html", import.meta.url)),
};
const PLACEHOLDER = {
  impressum: "has not published a legal notice",
  privacy: "is run by someone other than the KoFEM project",
};
const NOTICE = {
  impressum: `<p>Medieninhaber: Jane Operator</p>\n<p>Example Street 1, 1010 Vienna</p>`,
  privacy: `<h2>Contact</h2>\n<p>Jane Operator, privacy@example.org</p>`,
};

let scratch = "";
let root = "";
let legal = "";

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "kofem-legal-"));
  root = join(scratch, "html");
  legal = join(scratch, "legal");
  mkdirSync(legal);
  for (const [name, page] of Object.entries(PAGES)) {
    mkdirSync(join(root, name), { recursive: true });
    copyFileSync(page, join(root, name, "index.html"));
  }
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const served = (name) => readFileSync(join(root, name, "index.html"), "utf8");

function writeNotices(notices = NOTICE) {
  for (const [name, text] of Object.entries(notices)) {
    writeFileSync(join(legal, `${name}.html`), text);
  }
}

function run(env) {
  const result = spawnSync(["sh", SCRIPT, root], {
    env: { PATH: process.env.PATH ?? "", ...env },
  });
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
}

test("the pages as built show the self-hosted placeholders", () => {
  for (const name of Object.keys(PAGES)) {
    expect(served(name)).toContain(PLACEHOLDER[name]);
  }
});

test("without KOFEM_LEGAL the placeholders stay", () => {
  const before = Object.keys(PAGES).map(served);
  expect(run({}).exitCode).toBe(0);
  expect(Object.keys(PAGES).map(served)).toEqual(before);
});

test("KOFEM_LEGAL fills in the operator's part of both pages", () => {
  writeNotices();
  expect(run({ KOFEM_LEGAL: legal }).exitCode).toBe(0);
  for (const name of Object.keys(PAGES)) {
    expect(served(name)).toContain(NOTICE[name]);
    expect(served(name)).not.toContain(PLACEHOLDER[name]);
  }
  // The rest of each page (head, heading, layout) is untouched.
  expect(served("impressum")).toContain("<h1>Impressum</h1>");
  expect(served("impressum")).toContain(
    '<meta name="robots" content="noindex" />',
  );
  expect(served("privacy")).toContain("<h1>Privacy &amp; Cookies</h1>");
  expect(served("privacy")).toContain("<h2>Analytics cookies</h2>");
});

// A restarted container (restart: always, a crash) runs the entrypoint again
// on the pages it already filled; the block must still be there to refill,
// and an edited notice replaces the old one.
test("a restarted container fills the pages again", () => {
  writeNotices();
  expect(run({ KOFEM_LEGAL: legal }).exitCode).toBe(0);
  const edited = "<p>Edited notice</p>";
  writeNotices({ ...NOTICE, impressum: edited });
  const result = run({ KOFEM_LEGAL: legal });
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const page = served("impressum");
  expect(page).toContain(edited);
  expect(page).not.toContain(NOTICE.impressum);
  expect(page.split(edited)).toHaveLength(2);
  expect(served("privacy").split(NOTICE.privacy)).toHaveLength(2);
});

test("a notice with sed and awk metacharacters arrives verbatim", () => {
  const tricky = `<p>A & B / C \\1 $HOME "quoted" | pipe</p>`;
  writeNotices({ ...NOTICE, impressum: tricky });
  expect(run({ KOFEM_LEGAL: legal }).exitCode).toBe(0);
  expect(served("impressum")).toContain(tricky);
});

test("a missing legal folder stops the container", () => {
  const result = run({ KOFEM_LEGAL: join(scratch, "absent") });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("KOFEM_LEGAL");
});

for (const name of Object.keys(PAGES)) {
  test(`a missing ${name}.html stops the container and changes no page`, () => {
    writeNotices();
    rmSync(join(legal, `${name}.html`));
    const before = Object.keys(PAGES).map(served);
    const result = run({ KOFEM_LEGAL: legal });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(`${name}.html`);
    expect(Object.keys(PAGES).map(served)).toEqual(before);
  });

  test(`an empty ${name}.html stops the container`, () => {
    writeNotices({ ...NOTICE, [name]: " \n\t\n" });
    expect(run({ KOFEM_LEGAL: legal }).exitCode).not.toBe(0);
  });

  test(`a ${name} page without its block stops the container`, () => {
    writeFileSync(join(root, name, "index.html"), "<main></main>");
    writeNotices();
    expect(run({ KOFEM_LEGAL: legal }).exitCode).not.toBe(0);
  });
}

// A bind mount whose source is missing on the host makes Docker create an
// empty directory in its place.
test("a directory where a notice should be stops the container", () => {
  writeNotices();
  rmSync(join(legal, "privacy.html"));
  mkdirSync(join(legal, "privacy.html"));
  expect(run({ KOFEM_LEGAL: legal }).exitCode).not.toBe(0);
});
