// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The pre-flight checks the Solve panel runs in the solver worker (KOF-630).
// The worker runs one thing at a time and refuses a request while it is busy,
// with a mesh, a study or another check. A refused check did not run: it
// waits until the worker is free and asks again, and is never read as a
// failure or a pass.

import { describe, expect, test } from "bun:test";
import { createCheckSender } from "../../src/workers/checkSender";
import { WorkerBusyError, WorkerResetError } from "../../src/lib/workerError";

function setUp(answers: (() => Promise<string>)[]) {
  const log: string[] = [];
  const send = createCheckSender({
    idle: async () => {
      log.push("idle");
    },
    send: <T>(type: string): Promise<T> => {
      log.push(`send ${type}`);
      const next = answers.shift();
      if (next === undefined) throw new Error("asked once too often");
      return next() as Promise<T>;
    },
  });
  return { send, log };
}

describe("a pre-flight check", () => {
  test("waits for the worker to be free, then asks", async () => {
    const { send, log } = setUp([async () => "fine"]);
    expect(await send("thin_wall_check", {})).toBe("fine");
    expect(log).toEqual(["idle", "send thin_wall_check"]);
  });

  test("asks again when the worker was busy", async () => {
    const { send, log } = setUp([
      () => Promise.reject(new WorkerBusyError()),
      async () => "fine",
    ]);
    expect(await send("rigid_body_check", {})).toBe("fine");
    expect(log).toEqual([
      "idle",
      "send rigid_body_check",
      "idle",
      "send rigid_body_check",
    ]);
  });

  test("asks again when a cancel ended the worker under it", async () => {
    const { send } = setUp([
      () => Promise.reject(new WorkerResetError()),
      async () => "fine",
    ]);
    expect(await send("thin_wall_check", {})).toBe("fine");
  });

  test("is not sent once its answer is no longer wanted", async () => {
    const { send, log } = setUp([]);
    await expect(send("thin_wall_check", {}, () => false)).rejects.toThrow(
      /no longer wanted/,
    );
    expect(log).toEqual(["idle"]);
  });

  test("fails when the check itself fails", async () => {
    const { send } = setUp([
      () => Promise.reject(new Error("thin_wall_check: no surface mesh")),
    ]);
    await expect(send("thin_wall_check", {})).rejects.toThrow(
      /no surface mesh/,
    );
  });
});
