// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-672: a page asks a waiting release to take over only once its own
// requests have stopped (lib/requestsQuiet.ts).

import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { QUIET_MS, requestsQuiet } from "../../src/lib/requestsQuiet";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

// A page whose requests finish when the test says so.
function fakePage() {
  let finished: (() => void) | null = null;
  return {
    watch: (onFinished: () => void) => {
      finished = onFinished;
      return () => {
        finished = null;
      };
    },
    finishRequest: () => finished?.(),
    watched: () => finished !== null,
  };
}

test("resolves once no request has finished for the quiet time", async () => {
  const page = fakePage();
  let quiet = false;
  const done = requestsQuiet(page.watch).then(() => {
    quiet = true;
  });
  jest.advanceTimersByTime(QUIET_MS - 1);
  await Promise.resolve();
  expect(quiet).toBe(false);
  jest.advanceTimersByTime(1);
  await done;
  expect(quiet).toBe(true);
  expect(page.watched()).toBe(false);
});

test("a finished request starts the quiet time again", async () => {
  const page = fakePage();
  let quiet = false;
  const done = requestsQuiet(page.watch).then(() => {
    quiet = true;
  });
  for (let k = 0; k < 5; k++) {
    jest.advanceTimersByTime(QUIET_MS - 1);
    page.finishRequest();
  }
  jest.advanceTimersByTime(QUIET_MS - 1);
  await Promise.resolve();
  expect(quiet).toBe(false);
  jest.advanceTimersByTime(1);
  await done;
  expect(quiet).toBe(true);
});
