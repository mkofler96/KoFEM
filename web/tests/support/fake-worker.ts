// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Just enough of a Worker for sharedWorker: it records what the page posts and
// lets the test answer as solver.worker would.
export class FakeWorker {
  static all: FakeWorker[] = [];
  posted: { id: number; type: string; payload?: unknown }[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(message: FakeWorker["posted"][number]) {
    this.posted.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: unknown) {
    if (!this.onmessage) throw new Error("sharedWorker set no onmessage");
    this.onmessage({ data });
  }
}

export function liveWorker(): FakeWorker {
  // sharedWorker keeps one worker for every test file of a run; resetWorker()
  // after the fake is in place ends an earlier file's and makes one here.
  const live = FakeWorker.all.filter((w) => !w.terminated);
  if (live.length !== 1)
    throw new Error(`expected one live worker, found ${live.length}`);
  return live[0];
}

export function request(type: string): FakeWorker["posted"][number] {
  const sent = liveWorker().posted.findLast((m) => m.type === type);
  if (!sent) throw new Error(`the ${type} request never reached the worker`);
  return sent;
}
