// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The program without a window (src/headless/main.ts), built and run as a
// host runs it.

import { spawn } from "bun";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = fileURLToPath(new URL("../../", import.meta.url));

async function output(command, cwd) {
  const { stdout, stderr, exited } = spawn(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(stdout).text(),
    new Response(stderr).text(),
    exited,
  ]);
  return { out, err, code };
}

/** Builds the program into `folder`. */
export async function buildHeadless(folder) {
  const { code, err } = await output(
    [
      ...[process.execPath, "x", "vite", "build"],
      ...["-c", "vite.headless.config.ts", "--outDir", folder],
    ],
    WEB,
  );
  if (code !== 0) throw new Error(err);
}

/** What the program in `folder` writes, line by line, and its exit code. */
export async function runHeadless(folder, args, cwd) {
  const { out, code } = await output(
    [process.execPath, join(folder, "kofem.js"), ...args],
    cwd,
  );
  return { lines: out.trim().split("\n").map(JSON.parse), code };
}
