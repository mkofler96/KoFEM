// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Feature flags exist on dev only and are off by default (KOF-612): the dev
// deployment and development builds offer them; a production build on the
// production channel never does, whatever the browser has stored.

import { expect, test } from "bun:test";
import {
  FEATURE_FLAGS,
  enabledFlags,
  flagsOffered,
  parseStoredFlags,
  readStoredFlags,
  saveFlags,
  serializeFlags,
} from "../../src/lib/featureFlags";

test("the dev deployment offers feature flags", () => {
  expect(flagsOffered({ devBuild: false, channel: "dev" })).toBe(true);
});

test("a development build offers feature flags", () => {
  expect(flagsOffered({ devBuild: true, channel: null })).toBe(true);
});

test("a production build on the production channel offers none", () => {
  expect(flagsOffered({ devBuild: false, channel: null })).toBe(false);
});

test("every flag is off when nothing is stored", () => {
  const stored = parseStoredFlags(null);
  for (const flag of FEATURE_FLAGS)
    expect(enabledFlags(true, stored).has(flag)).toBe(false);
});

test("a stored flag is on where flags are offered", () => {
  const stored = parseStoredFlags(serializeFlags(new Set(["netgenRs"])));
  expect(enabledFlags(true, stored).has("netgenRs")).toBe(true);
});

test("stored flags are ignored where flags are not offered", () => {
  const stored = parseStoredFlags(serializeFlags(new Set(["netgenRs"])));
  expect(enabledFlags(false, stored).size).toBe(0);
});

test("a flag a later build removed is dropped from storage", () => {
  expect([...parseStoredFlags('["netgenRs","retiredFlag"]')]).toEqual([
    "netgenRs",
  ]);
});

test("stored flags that are not a list of names are refused", () => {
  expect(() => parseStoredFlags("netgenRs")).toThrow(/kofem.featureFlags/);
  expect(() => parseStoredFlags('{"netgenRs":true}')).toThrow(
    /kofem.featureFlags/,
  );
  expect(() => parseStoredFlags("[1]")).toThrow(/kofem.featureFlags/);
});

// Storage problems are reported, not hidden behind "every flag off": Settings
// shows them beside the flags.
const blocked = {
  getItem(): string | null {
    throw new Error("SecurityError");
  },
  setItem(): void {
    throw new Error("QuotaExceededError");
  },
};
const holding = (value: string | null) => {
  const store = { value };
  return {
    store,
    getItem: () => store.value,
    setItem: (_key: string, next: string) => {
      store.value = next;
    },
  };
};

test("storage the browser blocks is reported when flags are read", () => {
  const read = readStoredFlags(blocked);
  expect(read.problem).toBe("blocked");
  expect(read.flags.size).toBe(0);
});

test("stored flags that cannot be read are reported", () => {
  const read = readStoredFlags(holding("netgenRs"));
  expect(read.problem).toBe("unreadable");
  expect(read.flags.size).toBe(0);
});

test("readable stored flags report no problem", () => {
  const read = readStoredFlags(holding('["netgenRs"]'));
  expect(read.problem).toBeNull();
  expect([...read.flags]).toEqual(["netgenRs"]);
});

test("storage the browser blocks is reported when a flag is saved", () => {
  expect(saveFlags(blocked, new Set(["netgenRs"]))).toBe("blocked");
});

test("a saved flag is stored", () => {
  const storage = holding(null);
  expect(saveFlags(storage, new Set(["netgenRs"]))).toBeNull();
  expect(storage.store.value).toBe('["netgenRs"]');
});
