// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The messages of the estimate worker (estimate.worker.ts).

import type { PackedTessellation } from "../lib/meshEstimate";
import type { MeshSizes, Property } from "../store/geometrySlice";

export interface EstimateRequest {
  id: number;
  // The geometry the tessellation belongs to; the tessellation itself only
  // comes with the first request for it.
  key: number;
  tessellation?: PackedTessellation;
  properties: Property[];
  sizes: MeshSizes;
}

export type EstimateResponse =
  | { id: number; ok: true; elements: number }
  | { id: number; ok: false; error: string };
