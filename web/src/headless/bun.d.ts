// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What main.ts uses of Bun, which runs it. The rest of src runs in browsers, so
// Bun's own types would offer it things that are not there.

declare const Bun: {
  file(path: string): {
    text(): Promise<string>;
    json(): Promise<unknown>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
  };
  write(path: string, content: string): Promise<number>;
};
declare const process: { argv: string[]; exit(code: number): never };
