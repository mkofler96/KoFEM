// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The element estimate (lib/meshEstimate) in a worker of its own (KOF-630).
// It rebuilds Netgen's size field, which on a part with many short edges and
// small fillets takes a second or more, and it runs again for each size
// typed: off the main thread, typing does not wait for it. The solver worker
// is no place for it, since it runs one thing at a time and a mesh can take
// minutes. The handling itself is estimateHandler.ts.

import { loadFemModule } from "../lib/femModule.js";
import { estimateMesh } from "../lib/meshEstimate.js";
import { createEstimateHandler } from "./estimateHandler.js";
import type { EstimateRequest } from "./estimateTypes.js";

const handle = createEstimateHandler({
  load: loadFemModule,
  estimate: estimateMesh,
});

self.onmessage = async (event: MessageEvent<EstimateRequest>) => {
  self.postMessage(await handle(event.data));
};
