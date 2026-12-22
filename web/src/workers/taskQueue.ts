// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Run tasks one at a time, in the order they arrive. The solver worker has one
 * engine, and a solve keeps it across an asynchronous pause (the CG
 * continuation prompt), so a request that comes meanwhile waits its turn
 * instead of being refused (KOF-630). A task's failure is its own: the next
 * task runs all the same.
 */
export function serialTasks(): (
  task: () => Promise<void> | void,
) => Promise<void> {
  let tail: Promise<void> = Promise.resolve();
  // The caller hears of a failure through `run`; the queue only waits for it.
  const settled = (): void => undefined;
  return (task) => {
    const run = tail.then(task);
    tail = run.then(settled, settled);
    return run;
  };
}
