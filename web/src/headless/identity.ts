// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Which KoFEM this is, for the record of a run: the version it was built as,
// "dev" outside a release, and the two modules that mesh and solve, by their
// content. They are the files the worker loads, beside this program.

import { fileURLToPath } from "node:url";
import { APP_VERSION } from "../lib/version";
import mesher from "../wasm/pkg/kofem_wasm_emcc.wasm?url";
import solver from "../wasm/fem/kofem_wasm_bg.wasm?url";

async function hashOf(url: string): Promise<{ sha256: string }> {
  const bytes = await Bun.file(
    fileURLToPath(new URL(url, import.meta.url)),
  ).bytes();
  return { sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
}

export async function programIdentity() {
  return {
    name: "KoFEM",
    version: APP_VERSION,
    mesher: await hashOf(mesher),
    solver: await hashOf(solver),
  };
}
