// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-661: which stored acceptance counts, and what the gate runs.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  TERMS_STORAGE_KEY,
  TERMS_VERSION,
  recordAcceptance,
  termsAccepted,
} from "../../src/lib/terms";
import {
  answerTerms,
  requireTerms,
  useTermsGate,
} from "../../src/store/termsGate";

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

// A browser that refuses to store anything (a private window with storage
// blocked).
class RefusingStorage extends MemoryStorage {
  override setItem(): void {
    throw new Error("QuotaExceededError");
  }
}

let storage = new MemoryStorage();

beforeEach(() => {
  storage = new MemoryStorage();
  useTermsGate.setState({ pending: null, acceptedThisPage: false });
});

test("nothing stored: not accepted", () => {
  expect(termsAccepted(storage)).toBe(false);
});

test("an acceptance of the current version counts", () => {
  recordAcceptance(storage, new Date("2026-12-21T10:00:00Z"));
  expect(termsAccepted(storage)).toBe(true);
  expect(JSON.parse(storage.getItem(TERMS_STORAGE_KEY) ?? "")).toEqual({
    version: TERMS_VERSION,
    acceptedAt: "2026-12-21T10:00:00.000Z",
  });
});

test("an acceptance of another version does not count", () => {
  storage.setItem(
    TERMS_STORAGE_KEY,
    JSON.stringify({ version: "2000-01-01", acceptedAt: "2000-01-01" }),
  );
  expect(termsAccepted(storage)).toBe(false);
});

test("a value that is not an acceptance does not count", () => {
  for (const value of ["yes", "{}", '{"version":1}', "null", "[]"]) {
    storage.setItem(TERMS_STORAGE_KEY, value);
    expect(termsAccepted(storage)).toBe(false);
  }
});

test("accepted: the run starts at once and nothing is asked", () => {
  recordAcceptance(storage, new Date());
  let runs = 0;
  requireTerms(() => runs++, { storage });
  expect(runs).toBe(1);
  expect(useTermsGate.getState().pending).toBeNull();
});

test("not accepted: the run waits for an answer", () => {
  let runs = 0;
  requireTerms(() => runs++, { storage });
  expect(runs).toBe(0);
  expect(useTermsGate.getState().pending).not.toBeNull();
});

test("agreeing records the acceptance and starts the waiting run", () => {
  let runs = 0;
  requireTerms(() => runs++, { storage });
  answerTerms(true, storage);
  expect(runs).toBe(1);
  expect(termsAccepted(storage)).toBe(true);
  expect(useTermsGate.getState().pending).toBeNull();
});

test("declining drops the run and records nothing", () => {
  let runs = 0;
  requireTerms(() => runs++, { storage });
  answerTerms(false, storage);
  expect(runs).toBe(0);
  expect(storage.getItem(TERMS_STORAGE_KEY)).toBeNull();
  expect(useTermsGate.getState().pending).toBeNull();
});

test("declining tells the caller, which agreeing does not", () => {
  let declined = 0;
  requireTerms(() => {}, { storage, declined: () => declined++ });
  answerTerms(false, storage);
  expect(declined).toBe(1);
  requireTerms(() => {}, { storage, declined: () => declined++ });
  answerTerms(true, storage);
  expect(declined).toBe(1);
});

test("a second run asked for while the question is open is not started", () => {
  let first = 0;
  let second = 0;
  requireTerms(() => first++, { storage });
  requireTerms(() => second++, { storage });
  answerTerms(true, storage);
  expect([first, second]).toEqual([1, 0]);
});

test("a browser that stores nothing still runs after agreeing, for this page", () => {
  const refusing = new RefusingStorage();
  let runs = 0;
  requireTerms(() => runs++, { storage: refusing });
  answerTerms(true, refusing);
  expect(runs).toBe(1);
  requireTerms(() => runs++, { storage: refusing });
  expect(runs).toBe(2);
});

test("an answer with no question open is a bug", () => {
  expect(() => answerTerms(true, storage)).toThrow();
});

// A browser that refuses even to read (storage blocked by policy) asks every
// time rather than failing the solve.
test("a browser that cannot read storage asks", () => {
  const blocked = {
    getItem(): string | null {
      throw new Error("SecurityError");
    },
    setItem(): void {
      throw new Error("SecurityError");
    },
  };
  expect(termsAccepted(blocked)).toBe(false);
});

test("the Terms page states the version the app asks about", () => {
  const page = readFileSync(
    fileURLToPath(new URL("../../terms/index.html", import.meta.url)),
    "utf8",
  );
  expect(page).toContain(`<time datetime="${TERMS_VERSION}">`);
});

// A browser whose policy blocks site storage throws on reaching
// `localStorage` at all. The gate still asks, and runs once the user agrees.
const realStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
afterEach(() => {
  if (realStorage)
    Object.defineProperty(globalThis, "localStorage", realStorage);
});

test("blocked site storage: the gate asks and runs after agreeing", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError: access is denied for this document");
    },
  });
  let runs = 0;
  requireTerms(() => runs++);
  expect(runs).toBe(0);
  expect(useTermsGate.getState().pending).not.toBeNull();
  answerTerms(true);
  expect(runs).toBe(1);
});
