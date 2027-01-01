// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the program uses of Bun, which runs it. The rest of src runs in browsers, so
// Bun's own types would offer it things that are not there.

declare const Bun: {
  file(path: string): {
    text(): Promise<string>;
    json(): Promise<unknown>;
    bytes(): Promise<Uint8Array<ArrayBuffer>>;
  };
  write(path: string, content: string | Uint8Array): Promise<number>;
  CryptoHasher: new (algorithm: "sha256") => {
    update(data: string | Uint8Array): { digest(encoding: "hex"): string };
  };
};
declare const process: { argv: string[]; exit(code: number): never };

declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function realpathSync(path: string): string;
}
declare module "node:fs/promises" {
  export function mkdir(
    path: string,
    options: { recursive: true },
  ): Promise<string | undefined>;
}
declare module "node:path" {
  export function dirname(path: string): string;
  export function join(...parts: string[]): string;
  export function resolve(path: string): string;
  export const sep: string;
}
declare module "node:url" {
  export function fileURLToPath(url: URL): string;
}
declare module "node:util" {
  export function parseArgs(config: {
    args: string[];
    options: { out: { type: "string" } };
    allowPositionals: true;
  }): { values: { out?: string }; positionals: string[] };
}
