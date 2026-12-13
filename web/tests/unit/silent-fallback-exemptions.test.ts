// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// An exemption from kofem/no-silent-fallback states why that one default is
// not invented data. AGENTS.md: a repeated exemption means the shape is
// wrong, so the same reason written twice means a value or a branch that
// belongs in one place (KOF-481).

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../../src");
const EXEMPTION =
  /eslint-disable(?:-next-line|-line)?\s+kofem\/no-silent-fallback\s+--\s+(.+?)\s*(?:\*\/)?$/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      // The generated wasm-bindgen glue is not ours and is not linted.
      return entry.name === "wasm" ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

function exemptions(): Map<string, string[]> {
  const byReason = new Map<string, string[]>();
  for (const file of sourceFiles(SRC)) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        const match = EXEMPTION.exec(line);
        if (match === null) return;
        const at = `${relative(SRC, file)}:${index + 1}`;
        byReason.set(match[1], [...(byReason.get(match[1]) ?? []), at]);
      });
  }
  return byReason;
}

describe("no-silent-fallback exemptions", () => {
  test("are found at all", () => {
    expect(exemptions().size).toBeGreaterThan(0);
  });

  test("state each reason once", () => {
    const repeated = [...exemptions()].filter(([, at]) => at.length > 1);
    expect(repeated).toEqual([]);
  });
});
