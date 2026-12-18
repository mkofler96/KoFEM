// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The client of the estimate worker (KOF-630): the estimate runs off the main
// thread, each tessellation crosses once, and a crashed worker fails what it
// was asked and is replaced.

import { describe, expect, test } from "bun:test";
import {
  createEstimator,
  type EstimatePort,
} from "../../src/workers/estimateClient";
import type {
  EstimateRequest,
  EstimateResponse,
} from "../../src/workers/estimateTypes";
import type { PackedTessellation } from "../../src/lib/meshEstimate";

class FakeWorker implements EstimatePort {
  received: EstimateRequest[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<EstimateResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: EstimateRequest): void {
    this.received.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  answer(response: EstimateResponse): void {
    this.onmessage?.(new MessageEvent("message", { data: response }));
  }
  crash(): void {
    this.onerror?.(new ErrorEvent("error", { message: "out of memory" }));
  }
}

const packed = (): PackedTessellation => ({
  points: new Float64Array(9),
  triangles: new Uint32Array([0, 1, 2]),
  bodies: new Uint32Array([1]),
  faces: new Uint32Array([1]),
});
const sizes = { max: 5, min: 0.5, regions: {}, faces: {} };

function setUp() {
  const workers: FakeWorker[] = [];
  const { estimate, known } = createEstimator(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  return { workers, estimate, known };
}

describe("the estimate client", () => {
  test("answers each request with its own result", async () => {
    const { workers, estimate } = setUp();
    const surface = packed();
    const first = estimate(surface, [], sizes);
    const second = estimate(surface, [], { ...sizes, max: 2 });
    const [worker] = workers;
    const [a, b] = worker.received;
    worker.answer({ id: b.id, ok: true, elements: 2000 });
    worker.answer({ id: a.id, ok: true, elements: 500 });
    expect(await first).toBe(500);
    expect(await second).toBe(2000);
  });

  test("sends a tessellation once, and a new one when the geometry changes", () => {
    const { workers, estimate } = setUp();
    const one = packed();
    void estimate(one, [], sizes);
    void estimate(one, [], sizes);
    const other = packed();
    void estimate(other, [], sizes);
    const sent = workers[0].received;
    expect(sent.map((m) => m.tessellation !== undefined)).toEqual([
      true,
      false,
      true,
    ]);
    expect(sent[0].key).toBe(sent[1].key);
    expect(sent[2].key).not.toBe(sent[0].key);
  });

  // The Mesh panel asks again each time it opens, and the answer can take
  // a second on a detailed part (KOF-630).
  test("answers the same question again without the worker", async () => {
    const { workers, estimate, known } = setUp();
    const surface = packed();
    const first = estimate(surface, [], sizes);
    const [worker] = workers;
    expect(known(surface, [], sizes)).toBeUndefined();
    worker.answer({ id: worker.received[0].id, ok: true, elements: 430_000 });
    expect(await first).toBe(430_000);
    expect(known(surface, [], sizes)).toBe(430_000);
    expect(await estimate(surface, [], { ...sizes })).toBe(430_000);
    expect(worker.received).toHaveLength(1);
    expect(known(surface, [], { ...sizes, max: 2 })).toBeUndefined();
  });

  test("passes on the worker's refusal", async () => {
    const { workers, estimate } = setUp();
    const answer = estimate(packed(), [], sizes);
    const [worker] = workers;
    worker.answer({
      id: worker.received[0].id,
      ok: false,
      error: "mesh estimate: body 3 has no triangles",
    });
    await expect(answer).rejects.toThrow(/body 3/);
  });

  test("fails what a crashed worker was asked and starts a new one", async () => {
    const { workers, estimate } = setUp();
    const surface = packed();
    const lost = estimate(surface, [], sizes);
    workers[0].crash();
    await expect(lost).rejects.toThrow(/out of memory/);
    expect(workers[0].terminated).toBe(true);
    void estimate(surface, [], sizes);
    expect(workers).toHaveLength(2);
    // The new worker has no tessellation yet.
    expect(workers[1].received[0].tessellation).toBe(surface);
  });
});
