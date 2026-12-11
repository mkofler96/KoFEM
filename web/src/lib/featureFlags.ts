// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Feature flags (KOF-612): unfinished work that can be tried on dev without
// reaching production users. They are offered on the dev deployment and in
// development builds only, every one is off until switched on in Settings,
// and the choice is kept in this browser. A production build on the
// production channel offers none and ignores whatever is stored.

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

// Outside a page (bun tests, the example scripts) nothing is offered. The
// dev server and `build:dev` run in development mode; `import.meta.env.DEV`
// is false in the latter, which Vite builds with NODE_ENV=production.
const OFFERED =
  typeof document !== "undefined" &&
  flagsOffered({
    devBuild: import.meta.env.MODE === "development",
    channel: pageChannel(document),
  });

// Storage the browser blocks (some private modes) keeps flags for this visit
// only. Stored flags that cannot be read leave every flag off, the state a
// first visit has, and say so in the console.
function storedFlags(): Set<FeatureFlag> {
  if (!OFFERED) return new Set();
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return new Set();
  }
  try {
    return parseStoredFlags(raw);
  } catch (err) {
    console.error(err);
    return new Set();
  }
}

interface FeatureFlagState {
  /** Whether this page offers feature flags at all. */
  offered: boolean;
  enabled: ReadonlySet<FeatureFlag>;
  setFlag: (flag: FeatureFlag, on: boolean) => void;
}

export const useFeatureFlags = create<FeatureFlagState>((set, get) => ({
  offered: OFFERED,
  enabled: storedFlags(),
  setFlag: (flag, on) => {
    if (!get().offered)
      throw new Error(`Feature flags are not offered here (${flag}).`);
    const next = new Set(get().enabled);
    if (on) next.add(flag);
    else next.delete(flag);
    try {
      localStorage.setItem(STORAGE_KEY, serializeFlags(next));
    } catch {
      // Blocked storage: the flag holds for this visit only.
    }
    set({ enabled: next });
  },
}));

export function isFeatureEnabled(flag: FeatureFlag): boolean {
  const { offered, enabled } = useFeatureFlags.getState();
  return enabledFlags(offered, enabled).has(flag);
}
