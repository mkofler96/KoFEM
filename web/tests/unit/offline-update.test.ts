// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "bun:test";
import { updateStep } from "../../src/serviceWorker/update";

// What an open page does about the releases around it (KOF-614): the one it
// runs, the one whose worker controls it and the one that waits. B replaced
// A, and C replaced B.

const A = "/assets/app-A.js";
const B = "/assets/app-B.js";
const C = "/assets/app-C.js";

const stored = (entryScript: string) => ({ entryScript, stored: true });
const emptied = (entryScript: string) => ({ entryScript, stored: false });

describe("a page and the worker that controls it run the same release", () => {
  test("nothing waits: nothing to do", () => {
    expect(
      updateStep({ page: A, controller: stored(A), waiting: null }),
    ).toBe("none");
  });

  test("a newer release waits: offer it", () => {
    expect(updateStep({ page: A, controller: stored(A), waiting: B })).toBe(
      "ready",
    );
  });

  test("the worker's cache is incomplete: store the release again", () => {
    expect(
      updateStep({ page: A, controller: emptied(A), waiting: null }),
    ).toBe("store");
  });

  test("a newer release waits: offer it rather than store the old one", () => {
    expect(updateStep({ page: A, controller: emptied(A), waiting: B })).toBe(
      "ready",
    );
  });
});

describe("another release controls the page", () => {
  test("it took over in another tab: a reload opens it", () => {
    expect(
      updateStep({ page: A, controller: stored(B), waiting: null }),
    ).toBe("mismatch");
    expect(updateStep({ page: A, controller: stored(B), waiting: C })).toBe(
      "mismatch",
    );
  });

  // The page came from the network because the worker had none stored. A
  // reload would bring the same page again, so asking for one is no help.
  test("its cache is empty and the page's own release waits: hand over", () => {
    expect(updateStep({ page: C, controller: emptied(B), waiting: C })).toBe(
      "hand-over",
    );
  });

  test("its cache is empty and no release waits: ask for nothing", () => {
    expect(
      updateStep({ page: C, controller: emptied(B), waiting: null }),
    ).toBe("none");
  });

  test("its cache is empty and a still newer release waits: offer it", () => {
    expect(updateStep({ page: B, controller: emptied(A), waiting: C })).toBe(
      "ready",
    );
  });
});

test("a page no worker controls has nothing to do", () => {
  expect(updateStep({ page: A, controller: null, waiting: B })).toBe("none");
});
