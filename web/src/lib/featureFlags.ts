// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Feature flags (KOF-612): unfinished work that can be tried on dev without
// reaching production users. Only development builds and the :dev image
// contain them (vite-feature-flags.ts, KOF-642); a production build has none.
// Where they are built in, they are offered on the dev deployment and in
// development mode only, every one is off until switched on in Settings, and
// the choice is kept in this browser. Anywhere else none is offered and
// whatever is stored is ignored.

import { create } from "zustand";
import { pageChannel, type Channel } from "./channel";

export const FEATURE_FLAGS = ["netgenRs"] as const;

export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

const STORAGE_KEY = "kofem.featureFlags";

function isFeatureFlag(name: unknown): name is FeatureFlag {
  return FEATURE_FLAGS.some((flag) => flag === name);
}

export function flagsOffered(where: {
  devBuild: boolean;
  channel: Channel | null;
}): boolean {
  return where.devBuild || where.channel === "dev";
}

// A name stored by an earlier build that no longer has the flag is dropped:
// the flag's work has shipped or been abandoned.
export function parseStoredFlags(raw: string | null): Set<FeatureFlag> {
  if (raw === null) return new Set();
  let names: unknown;
  try {
    names = JSON.parse(raw);
  } catch {
    throw new Error(
      `Stored feature flags (${STORAGE_KEY}) are not JSON: ${raw}`,
    );
  }
  if (!Array.isArray(names) || !names.every((n) => typeof n === "string"))
    throw new Error(
      `Stored feature flags (${STORAGE_KEY}) are not a list of names: ${raw}`,
    );
  return new Set(names.filter(isFeatureFlag));
}

export function serializeFlags(flags: ReadonlySet<FeatureFlag>): string {
  return JSON.stringify(FEATURE_FLAGS.filter((flag) => flags.has(flag)));
}

export function enabledFlags(
  offered: boolean,
  stored: ReadonlySet<FeatureFlag>,
): ReadonlySet<FeatureFlag> {
  return offered ? stored : new Set();
}

// Outside a page (bun tests, the example scripts) nothing is offered, and
// Vite's build constant is not defined there. The dev server and `build:dev`
// run in development mode; `import.meta.env.DEV` is false in the latter,
// which Vite builds with NODE_ENV=production.
const OFFERED =
  typeof document !== "undefined" &&
  __KOFEM_FEATURE_FLAGS__ &&
  flagsOffered({
    devBuild: import.meta.env.MODE === "development",
    channel: pageChannel(document),
  });

/**
 * Why the flags could not be kept: storage the browser blocks (some private
 * modes), or stored flags that cannot be read. Settings shows it beside the
 * flags, which then hold for this visit only.
 */
export type FlagStorageProblem = "blocked" | "unreadable";

export function readStoredFlags(storage: Pick<Storage, "getItem">): {
  flags: Set<FeatureFlag>;
  problem: FlagStorageProblem | null;
} {
  let raw: string | null;
  try {
    raw = storage.getItem(STORAGE_KEY);
  } catch (err) {
    console.error(err);
    return { flags: new Set(), problem: "blocked" };
  }
  try {
    return { flags: parseStoredFlags(raw), problem: null };
  } catch (err) {
    console.error(err);
    return { flags: new Set(), problem: "unreadable" };
  }
}

export function saveFlags(
  storage: Pick<Storage, "setItem">,
  flags: ReadonlySet<FeatureFlag>,
): FlagStorageProblem | null {
  try {
    storage.setItem(STORAGE_KEY, serializeFlags(flags));
    return null;
  } catch (err) {
    console.error(err);
    return "blocked";
  }
}

interface FeatureFlagState {
  /** Whether this page offers feature flags at all. */
  offered: boolean;
  enabled: ReadonlySet<FeatureFlag>;
  storageProblem: FlagStorageProblem | null;
  setFlag: (flag: FeatureFlag, on: boolean) => void;
}

// Reaching `localStorage` itself throws where the browser blocks it, so it is
// reached inside the calls that report that.
const browserStorage: Pick<Storage, "getItem" | "setItem"> = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

const stored = OFFERED
  ? readStoredFlags(browserStorage)
  : { flags: new Set<FeatureFlag>(), problem: null };

export const useFeatureFlags = create<FeatureFlagState>((set, get) => ({
  offered: OFFERED,
  enabled: stored.flags,
  storageProblem: stored.problem,
  setFlag: (flag, on) => {
    if (!get().offered)
      throw new Error(`Feature flags are not offered here (${flag}).`);
    const next = new Set(get().enabled);
    if (on) next.add(flag);
    else next.delete(flag);
    set({ enabled: next, storageProblem: saveFlags(browserStorage, next) });
  },
}));

export function isFeatureEnabled(flag: FeatureFlag): boolean {
  const { offered, enabled } = useFeatureFlags.getState();
  return enabledFlags(offered, enabled).has(flag);
}
