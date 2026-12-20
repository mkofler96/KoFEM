// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Page } from "@playwright/test";

// A gate on the solver worker's messages to the page, for a test that has to
// see a stage of a mesh or solve while it lasts (KOF-540). Armed with a
// pattern, the gate lets messages through until one matches, delivers that
// one, and then holds every later message until the test releases it, so the
// app stays in the state the matching message left it in. Messages are
// delivered in order: nothing is dropped or reordered. Install before the page
// loads: the app creates its worker on startup.

// A partial message: every key it names must match, recursively.
export type MessagePattern = { [key: string]: unknown };

interface GateWindow {
  __workerGate: {
    arm(pattern: MessagePattern): void;
    hold(): void;
    release(): void;
    holding(): boolean;
  };
}

export async function installWorkerGate(page: Page): Promise<void> {
  await page.addInitScript(() => {
    type Delivery = { data: unknown; deliver: () => void };
    let pattern: { [key: string]: unknown } | null = null;
    let holding = false;
    let queue: Delivery[] = [];
    const matches = (data: unknown, want: unknown): boolean =>
      want !== null && typeof want === "object"
        ? data !== null &&
          typeof data === "object" &&
          Object.entries(want).every(([key, value]) =>
            matches((data as Record<string, unknown>)[key], value),
          )
        : data === want;
    const pass = (delivery: Delivery) => {
      if (holding) {
        queue.push(delivery);
        return;
      }
      delivery.deliver();
      if (pattern !== null && matches(delivery.data, pattern)) {
        pattern = null;
        holding = true;
      }
    };
    const NativeWorker = window.Worker;
    class GatedWorker extends NativeWorker {
      override set onmessage(handler: ((event: MessageEvent) => void) | null) {
        super.onmessage =
          handler === null
            ? null
            : (event: MessageEvent) =>
                pass({
                  data: event.data,
                  deliver: () => handler.call(this, event),
                });
      }
      override get onmessage() {
        return super.onmessage;
      }
    }
    window.Worker = GatedWorker;
    (window as unknown as GateWindow).__workerGate = {
      arm(next) {
        pattern = next;
      },
      hold() {
        holding = true;
      },
      release() {
        holding = false;
        const held = queue;
        queue = [];
        for (const delivery of held) pass(delivery);
      },
      holding: () => holding,
    };
  });
}

// Hold the worker's messages after the next one that matches `pattern`.
export async function holdAfter(
  page: Page,
  pattern: MessagePattern,
): Promise<void> {
  await page.evaluate(
    (p) => (window as unknown as GateWindow).__workerGate.arm(p),
    pattern,
  );
}

// Hold every message from now on, for work whose only message is its answer.
export async function holdNow(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as GateWindow).__workerGate.hold(),
  );
}

// Wait until the gate holds: the matching message has been delivered.
export async function waitUntilHeld(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    (window as unknown as GateWindow).__workerGate.holding(),
  );
}

// Deliver what was held, in order, and let later messages through.
export async function releaseGate(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as GateWindow).__workerGate.release(),
  );
}
