// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "bun:test";
import { runProgram } from "../support/program.mjs";

test("the generated notes pages and sitemap block are current", async () => {
  const { exitCode, output } = await runProgram("notes/generate.mjs", [
    "--check",
  ]);
  expect(exitCode, output).toBe(0);
});
