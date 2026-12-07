// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The blog. Its pages and its sitemap block are generated from the posts in
// web/blog/posts/ (docs/blog/README.md); the check mode fails when a
// committed page no longer matches its source.

import { expect, test } from "bun:test";
import { runProgram } from "../support/program.mjs";

test("the generated blog pages and sitemap block are current", async () => {
  const { exitCode, output } = await runProgram("blog/generate.mjs", [
    "--check",
  ]);
  expect(exitCode, output).toBe(0);
});
