// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// After a WebAssembly trap or abort the module's memory is as it was mid-call
// (KOF-669): whichever request hit it, the next one gets a fresh worker. A mesh
// already did; an import or a check that trapped handed its engine on.

import { afterAll, beforeAll, expect, test } from "bun:test";

class FakeWorker {
  static all: FakeWorker[] = [];
  posted: { id: number; type: string }[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  terminated = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(message: { id: number; type: string }) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated = true;
  }
}

const live = () => FakeWorker.all.filter((worker) => !worker.terminated);

const scope = globalThis as { Worker?: unknown };
const previousWorker = scope.Worker;
beforeAll(async () => {
  scope.Worker = FakeWorker;
  const { resetWorker } = await import("../../src/workers/sharedWorker.ts");
  resetWorker();
});
afterAll(() => {
  scope.Worker = previousWorker;
});

async function failedImport(failure: Record<string, unknown>) {
  const { sendToWorker } = await import("../../src/workers/sharedWorker.ts");
  const request = sendToWorker("parse_step", {}, null);
  const [worker] = live();
  const sent = worker.posted.at(-1);
  worker.onmessage?.({
    data: { id: sent?.id, ok: false, stage: "geometry_import", ...failure },
  });
  await request.then(
    () => {
      throw new Error("the import did not fail");
    },
    () => undefined,
  );
  return worker;
}

test("an engine that trapped in an import is replaced", async () => {
  const worker = await failedImport({
    error: "RuntimeError: Aborted()",
    moduleLost: true,
  });
  expect(worker.terminated).toBe(true);
  expect(live()).toHaveLength(1);
});

test("an engine that refused a file is kept", async () => {
  const worker = await failedImport({ error: "invalid STEP file" });
  expect(worker.terminated).toBe(false);
});
