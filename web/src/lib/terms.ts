// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-661: which version of the Terms of Use (/terms/) this browser accepted.
// The acceptance is kept in the browser only; there are no accounts.

// The date of the Terms in force. Any change to /terms/ (web/terms/index.html)
// bumps it, and the page's <time datetime> with it, so the app asks again
// before the next solve. It is built into the app: an operator's part
// (KOFEM_LEGAL/terms.html) is mounted at container start, so a change there
// asks again only with a release that bumps this date.
export const TERMS_VERSION = "2026-12-21";

export const TERMS_STORAGE_KEY = "kofem.termsAccepted";

export type TermsStorage = Pick<Storage, "getItem" | "setItem">;

// The browser's localStorage, reached only when read or written: a browser
// that blocks site storage throws on `localStorage` itself, and the callers
// below handle that as they handle a refused read or write.
export const browserStorage: TermsStorage = {
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
};

interface Acceptance {
  version: string;
  acceptedAt: string;
}

function isAcceptance(value: unknown): value is Acceptance {
  if (typeof value !== "object" || value === null) return false;
  const { version, acceptedAt } = value as Record<string, unknown>;
  return typeof version === "string" && typeof acceptedAt === "string";
}

// Whether this browser accepted the current version. A value that is not an
// acceptance, or storage the browser will not let us read, counts as not
// accepted: the user is asked, never assumed to have agreed.
export function termsAccepted(storage: TermsStorage): boolean {
  let stored: string | null;
  try {
    stored = storage.getItem(TERMS_STORAGE_KEY);
  } catch {
    return false;
  }
  if (stored === null) return false;
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return false;
  }
  return isAcceptance(value) && value.version === TERMS_VERSION;
}

// Throws when the browser refuses to store it; the caller decides what that
// means for the current page.
export function recordAcceptance(storage: TermsStorage, at: Date): void {
  const acceptance: Acceptance = {
    version: TERMS_VERSION,
    acceptedAt: at.toISOString(),
  };
  storage.setItem(TERMS_STORAGE_KEY, JSON.stringify(acceptance));
}
