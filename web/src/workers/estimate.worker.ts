// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The element estimate (lib/meshEstimate) in a worker of its own (KOF-630).
// It rebuilds Netgen's size field, which on a part with many short edges and
// small fillets takes a second or more, and it runs again for each size
// typed: off the main thread, typing does not wait for it. The solver worker
// is no place for it, since it runs one thing at a time and a mesh can take
// minutes.

import { loadFemModule } from "../lib/femModule.js";
import { estimateMesh, type PackedTessellation } from "../lib/meshEstimate.js";
import type { EstimateRequest, EstimateResponse } from "./estimateTypes.js";

// The tessellation is sent once per geometry and kept under its key.
let kept: { key: number; tessellation: PackedTessellation } | null = null;

self.onmessage = async (event: MessageEvent<EstimateRequest>) => {
  const { id, key, tessellation, properties, sizes } = event.data;
  let reply: EstimateResponse;
  try {
    if (tessellation !== undefined) kept = { key, tessellation };
    if (kept === null)
      throw new Error(`mesh estimate: the worker has no tessellation ${key}`);
    if (kept.key !== key)
      throw new Error(
        `mesh estimate: the worker has tessellation ${kept.key}, not ${key}`,
      );
    await loadFemModule();
    reply = {
      id,
      ok: true,
      elements: estimateMesh(kept.tessellation, properties, sizes),
    };
  } catch (err) {
    reply = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  self.postMessage(reply);
};
