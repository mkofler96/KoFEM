// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import { updateStep } from "../../src/serviceWorker/update";

// What an open page does about the releases around it (KOF-614): the one it
// runs, the one whose worker controls it and the one that waits, each named
// by its entry script. The second release replaced the first, and the third
// replaced the second.

const FIRST = "/assets/app-first.js";
const SECOND = "/assets/app-second.js";
const THIRD = "/assets/app-third.js";

const stored = (entryScript: string) => ({ entryScript, stored: true });
const emptied = (entryScript: string) => ({ entryScript, stored: false });

describe("a page and the worker that controls it run the same release", () => {
  test("nothing waits: nothing to do", () => {
    expect(
      updateStep({ page: FIRST, controller: stored(FIRST), waiting: null }),
    ).toBe("none");
  });

  test("a newer release waits: offer it", () => {
    expect(
      updateStep({ page: FIRST, controller: stored(FIRST), waiting: SECOND }),
    ).toBe("ready");
  });

  // The worker stores the lost files again on its own (sw.ts).
  test("the worker's cache is incomplete: nothing to ask", () => {
    expect(
      updateStep({ page: FIRST, controller: emptied(FIRST), waiting: null }),
    ).toBe("none");
  });

  test("the worker's cache is incomplete and a newer release waits: offer it", () => {
    expect(
      updateStep({ page: FIRST, controller: emptied(FIRST), waiting: SECOND }),
    ).toBe("ready");
  });
});

describe("another release controls the page", () => {
  test("it took over in another tab: a reload opens it", () => {
    expect(
      updateStep({ page: FIRST, controller: stored(SECOND), waiting: null }),
    ).toBe("mismatch");
    expect(
      updateStep({ page: FIRST, controller: stored(SECOND), waiting: THIRD }),
    ).toBe("mismatch");
  });

  // The page came from the network because the worker had none stored. FIRST
  // reload would bring the same page again, so asking for one is no help.
  test("its cache is empty and the page's own release waits: hand over", () => {
    expect(
      updateStep({ page: THIRD, controller: emptied(SECOND), waiting: THIRD }),
    ).toBe("hand-over");
  });

  test("its cache is empty and no release waits: ask for nothing", () => {
    expect(
      updateStep({ page: THIRD, controller: emptied(SECOND), waiting: null }),
    ).toBe("none");
  });

  test("its cache is empty and a still newer release waits: offer it", () => {
    expect(
      updateStep({ page: SECOND, controller: emptied(FIRST), waiting: THIRD }),
    ).toBe("ready");
  });
});

test("a page no worker controls has nothing to do", () => {
  expect(updateStep({ page: FIRST, controller: null, waiting: SECOND })).toBe(
    "none",
  );
});
