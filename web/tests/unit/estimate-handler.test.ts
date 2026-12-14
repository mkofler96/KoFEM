// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The estimate worker's handling of a request (KOF-630). Requests that come
// in while the Rust module still loads each estimate the tessellation they
// were sent for, not the one a later request brought.

import { expect, test } from "bun:test";
import { createEstimateHandler } from "../../src/workers/estimateHandler";
import type { PackedTessellation } from "../../src/lib/meshEstimate";

const packed = (): PackedTessellation => ({
  points: new Float64Array(9),
  triangles: new Uint32Array([0, 1, 2]),
  bodies: new Uint32Array([1]),
  faces: new Uint32Array([1]),
});
const sizes = { max: 5, min: 0.5, regions: {}, faces: {} };

test("each request estimates its own tessellation while the module loads", async () => {
  let loaded!: () => void;
  const loading = new Promise<void>((resolve) => (loaded = resolve));
  const first = packed();
  const second = packed();
  const handle = createEstimateHandler({
    load: () => loading,
    estimate: (tessellation) => (tessellation === first ? 1 : 2),
  });
  const answers = [
    handle({ id: 1, key: 1, tessellation: first, properties: [], sizes }),
    handle({ id: 2, key: 2, tessellation: second, properties: [], sizes }),
  ];
  loaded();
  expect(await Promise.all(answers)).toEqual([
    { id: 1, ok: true, elements: 1 },
    { id: 2, ok: true, elements: 2 },
  ]);
});

test("a request for a tessellation the worker does not hold is refused", async () => {
  const handle = createEstimateHandler({
    load: async () => undefined,
    estimate: () => 1,
  });
  const answer = await handle({ id: 1, key: 7, properties: [], sizes });
  expect(answer).toEqual({
    id: 1,
    ok: false,
    error: "mesh estimate: the worker has no tessellation 7",
  });
});
