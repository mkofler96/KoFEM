// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Where the app writes what its engine says: the browser's console, and stderr
// in the headless command (headless/main), whose stdout is its answer.

type Write = (...line: unknown[]) => void;

let write: Write = (...line) => console.log(...line);

export const log: Write = (...line) => write(...line);

export function logTo(next: Write): void {
  write = next;
}
