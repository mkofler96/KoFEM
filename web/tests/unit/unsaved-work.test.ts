// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What counts as unsaved work (KOF-619): the model, its setup and its results
// as the analysis file stores them, compared with the last opened or saved
// state. Leaving the page asks only while there is some.

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import "../support/browser-globals.mjs";

const { useModelStore } = await import("../../src/store/modelStore");
const {
  confirmDiscard,
  confirmLeave,
  guardUnsavedWork,
  hasUnsavedWork,
  markSaved,
  stayOnPage,
} = await import("../../src/lib/unsavedWork");

const store = () => useModelStore.getState();

// The tests put a few browser functions on the shared `window`; the files that
// run after this one get it back as it was.
const bare = { ...window };
afterAll(() => {
  for (const name of Object.keys(window))
    if (!(name in bare)) Reflect.deleteProperty(window, name);
  Object.assign(window, bare);
});

function answer(yes: boolean) {
  const confirm = mock((_question: string) => yes);
  Object.assign(window, { confirm });
  return confirm;
}

beforeEach(() => {
  store().reset();
  markSaved(store());
});

describe("unsaved work", () => {
  test("an untouched session has none", () => {
    expect(hasUnsavedWork()).toBe(false);
  });

  test("a changed model, setup or result is unsaved", () => {
    const edits: [string, () => void][] = [
      ["name", () => store().setModelName("Bracket")],
      ["element order", () => store().setElementOrder(2)],
      ["temperature", () => store().setTemperature("20")],
      [
        "weight and inertia",
        () =>
          store().setAcceleration({
            atOrigin: [0, 0, -9810],
            gradient: Array.from({ length: 9 }, () => 0),
          }),
      ],
      [
        "result",
        () => store().setResult({ displacements: new Float64Array() }),
      ],
    ];
    for (const [what, edit] of edits) {
      store().reset();
      markSaved(store());
      edit();
      expect([what, hasUnsavedWork()]).toEqual([what, true]);
    }
  });

  test("what is on screen is not work: the step, the view and the field shown", () => {
    store().setMode("solve");
    store().setViewRepr("wireframe");
    store().setResultType("Von Mises stress");
    expect(hasUnsavedWork()).toBe(false);
  });

  test("a setting put back to its saved value is saved", () => {
    const { elementOrder } = store();
    store().setElementOrder(2);
    store().setElementOrder(elementOrder);
    expect(hasUnsavedWork()).toBe(false);
  });

  test("a save covers what it wrote, not what changed since", () => {
    store().setModelName("Bracket");
    const written = store();
    store().setElementOrder(2);
    markSaved(written);
    expect(hasUnsavedWork()).toBe(true);
    markSaved(store());
    expect(hasUnsavedWork()).toBe(false);
  });
});

describe("the question before work is lost", () => {
  test("is asked only with unsaved work", () => {
    const confirm = answer(false);
    expect(confirmDiscard("Discard?")).toBe(true);
    expect(confirmLeave("Leave?")).toBe(true);
    expect(confirm).not.toHaveBeenCalled();

    store().setModelName("Bracket");
    expect(confirmDiscard("Discard?")).toBe(false);
    expect(confirmLeave("Leave?")).toBe(false);
    expect(confirm.mock.calls).toEqual([["Discard?"], ["Leave?"]]);
  });
});

describe("leaving the page", () => {
  // The window's beforeunload listeners, as the browser would call them.
  const listeners = new Set<(event: Event) => void>();
  beforeAll(() => {
    Object.assign(window, {
      addEventListener: (type: string, listener: (event: Event) => void) => {
        if (type === "beforeunload") listeners.add(listener);
      },
      removeEventListener: (type: string, listener: (event: Event) => void) => {
        if (type === "beforeunload") listeners.delete(listener);
      },
    });
  });
  const browserAsks = () => {
    const event = new Event("beforeunload", { cancelable: true });
    for (const listener of listeners) listener(event);
    return event.defaultPrevented;
  };

  test("the page listens for it only while there is unsaved work", () => {
    const stop = guardUnsavedWork();
    expect(listeners.size).toBe(0);
    store().setModelName("Bracket");
    expect(listeners.size).toBe(1);
    expect(browserAsks()).toBe(true);
    markSaved(store());
    expect(listeners.size).toBe(0);
    store().setModelName("Other");
    expect(listeners.size).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
  });

  test("a guard started with unsaved work listens at once", () => {
    store().setModelName("Bracket");
    const stop = guardUnsavedWork();
    expect(browserAsks()).toBe(true);
    stop();
  });

  test("a confirmed leave is not asked about twice, and the next one is", () => {
    const stop = guardUnsavedWork();
    store().setModelName("Bracket");
    answer(true);
    expect(confirmLeave("Leave?")).toBe(true);
    expect(browserAsks()).toBe(false);
    expect(browserAsks()).toBe(true);
    stop();
  });

  test("a confirmed leave that fails asks again next time", () => {
    const stop = guardUnsavedWork();
    store().setModelName("Bracket");
    answer(true);
    confirmLeave("Reload?");
    stayOnPage();
    expect(browserAsks()).toBe(true);
    stop();
  });
});
