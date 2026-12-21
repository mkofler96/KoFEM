// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// docker-entrypoint.d/35-kofem-impressum.sh fills the /impressum/ page at
// container start (KOF-659). The operator's legal notice is deployment data,
// not part of the public source: KOFEM_IMPRESSUM names an HTML fragment
// mounted into the container. Without it (a self-hosted instance) the page
// keeps its placeholder. With it, a file that is missing, empty or not a file
// stops the container, so a lost mount never publishes the placeholder.
//
// Each test runs the real script on a scratch copy of the page.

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
  new URL("../../docker-entrypoint.d/35-kofem-impressum.sh", import.meta.url),
);
const PAGE = fileURLToPath(
  new URL("../../impressum/index.html", import.meta.url),
);

const PLACEHOLDER = "has not published a legal notice";
const NOTICE = `<p>Medieninhaber: Jane Operator</p>\n<p>Example Street 1, 1010 Vienna</p>`;

let scratch = "";
let root = "";

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "kofem-impressum-"));
  root = join(scratch, "html");
  mkdirSync(join(root, "impressum"), { recursive: true });
  copyFileSync(PAGE, join(root, "impressum", "index.html"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const served = () =>
  readFileSync(join(root, "impressum", "index.html"), "utf8");

function run(env) {
  const result = spawnSync(["sh", SCRIPT, root], {
    env: { PATH: process.env.PATH ?? "", ...env },
  });
  return {
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
  };
}

test("the page as built shows the self-hosted placeholder", () => {
  expect(served()).toContain(PLACEHOLDER);
});

test("without KOFEM_IMPRESSUM the placeholder stays", () => {
  const before = served();
  expect(run({}).exitCode).toBe(0);
  expect(served()).toBe(before);
});

test("KOFEM_IMPRESSUM replaces the placeholder with the operator's notice", () => {
  const file = join(scratch, "impressum.html");
  writeFileSync(file, NOTICE);
  expect(run({ KOFEM_IMPRESSUM: file }).exitCode).toBe(0);
  const page = served();
  expect(page).toContain(NOTICE);
  expect(page).not.toContain(PLACEHOLDER);
  // The rest of the page (head, heading, layout) is untouched.
  expect(page).toContain("<h1>Impressum</h1>");
  expect(page).toContain('<meta name="robots" content="noindex" />');
});

test("a notice with sed and awk metacharacters arrives verbatim", () => {
  const file = join(scratch, "impressum.html");
  const tricky = `<p>A & B / C \\1 $HOME "quoted" | pipe</p>`;
  writeFileSync(file, tricky);
  expect(run({ KOFEM_IMPRESSUM: file }).exitCode).toBe(0);
  expect(served()).toContain(tricky);
});

test("a missing notice file stops the container", () => {
  const result = run({ KOFEM_IMPRESSUM: join(scratch, "absent.html") });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("KOFEM_IMPRESSUM");
  expect(served()).toContain(PLACEHOLDER);
});

test("an empty notice file stops the container", () => {
  const file = join(scratch, "impressum.html");
  writeFileSync(file, " \n\t\n");
  expect(run({ KOFEM_IMPRESSUM: file }).exitCode).not.toBe(0);
});

// A bind mount whose source is missing on the host makes Docker create an
// empty directory in its place.
test("a directory where the notice should be stops the container", () => {
  const dir = join(scratch, "impressum.html");
  mkdirSync(dir);
  expect(run({ KOFEM_IMPRESSUM: dir }).exitCode).not.toBe(0);
});

test("a page without the notice block stops the container", () => {
  writeFileSync(join(root, "impressum", "index.html"), "<main></main>");
  const file = join(scratch, "impressum.html");
  writeFileSync(file, NOTICE);
  expect(run({ KOFEM_IMPRESSUM: file }).exitCode).not.toBe(0);
});
