/// <reference lib="webworker" />
// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Reads one 3D file off the main thread: a large STEP assembly takes seconds.

import occtImport from "occt-import-js";
import occtWasm from "occt-import-js/dist/occt-import-js.wasm?url";
import type { ModelFormat } from "./contract";
import { readModel, type ModelBody } from "./readModel";

export interface ReadRequest {
  url: string;
  format: ModelFormat;
}

export type ReadReply = { bodies: ModelBody[] } | { error: string };

self.onmessage = async ({ data }: MessageEvent<ReadRequest>) => {
  let reply: ReadReply;
  try {
    const response = await fetch(data.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const occt =
      data.format === "step"
        ? await occtImport({ locateFile: () => occtWasm })
        : null;
    reply = { bodies: readModel(bytes, data.format, occt) };
  } catch (err) {
    reply = { error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};
