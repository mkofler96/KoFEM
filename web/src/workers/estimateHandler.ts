// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the estimate worker (estimate.worker.ts) does with a request, apart
// from the worker itself so a test can run it.

import type { PackedTessellation } from "../lib/meshEstimate";
import type { MeshSizes, Property } from "../store/geometrySlice";
import type { EstimateRequest, EstimateResponse } from "./estimateTypes";

export function createEstimateHandler({
  load,
  estimate,
}: {
  load: () => Promise<void>;
  estimate: (
    tessellation: PackedTessellation,
    properties: Property[],
    sizes: MeshSizes,
  ) => number;
}): (request: EstimateRequest) => Promise<EstimateResponse> {
  // The tessellation is sent once per geometry and kept under its key.
  let kept: { key: number; tessellation: PackedTessellation } | null = null;
  return async ({ id, key, tessellation, properties, sizes }) => {
    try {
      if (tessellation !== undefined) kept = { key, tessellation };
      if (kept === null)
        throw new Error(`mesh estimate: the worker has no tessellation ${key}`);
      if (kept.key !== key)
        throw new Error(
          `mesh estimate: the worker has tessellation ${kept.key}, not ${key}`,
        );
      // Taken before the wait: a later request may bring another geometry.
      const own = kept.tessellation;
      await load();
      return { id, ok: true, elements: estimate(own, properties, sizes) };
    } catch (err) {
      return {
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };
}
