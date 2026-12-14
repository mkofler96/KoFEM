// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The solver worker runs one request at a time, in the order they arrive
// (src/workers/taskQueue.ts). KOF-630: it refused a request that came during an
// asynchronous solve as "busy", so the pre-flight checks sent while a
// refinement study solved failed and asked the user to report a problem.

import { describe, expect, test } from "bun:test";
import { serialTasks } from "../../src/workers/taskQueue";

// A task that runs until the test releases it.
function gate() {
  let release = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, done };
}

describe("serialTasks", () => {
  test("a task that arrives during another waits for it, then runs", async () => {
    const run = serialTasks();
    const order: string[] = [];
    const solve = gate();
    const first = run(async () => {
      order.push("solve starts");
      await solve.done;
      order.push("solve ends");
    });
    const second = run(() => {
      order.push("check");
    });
    await Promise.resolve();
    expect(order).toEqual(["solve starts"]);
    solve.release();
    await Promise.all([first, second]);
    expect(order).toEqual(["solve starts", "solve ends", "check"]);
  });

  test("tasks run in the order they arrived", async () => {
    const run = serialTasks();
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3].map((n) =>
        run(async () => {
          await Promise.resolve();
          order.push(n);
        }),
      ),
    );
    expect(order).toEqual([1, 2, 3]);
  });

  test("a task that fails rejects its own promise and the next one still runs", async () => {
    const run = serialTasks();
    const failed = run(() => {
      throw new Error("solve failed");
    });
    let ran = false;
    const next = run(() => {
      ran = true;
    });
    await expect(failed).rejects.toThrow("solve failed");
    await next;
    expect(ran).toBe(true);
  });
});
