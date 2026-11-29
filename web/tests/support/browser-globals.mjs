// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The browser globals the app's store reads when its modules load, for tests
// that import app code outside a browser. Import it before that code, with a
// dynamic import after it, since static imports load first.

globalThis.localStorage ??= {
  getItem: () => null,
  setItem() {
    // Nothing is persisted outside a browser.
  },
  removeItem() {
    // Nothing is persisted outside a browser.
  },
};
globalThis.window ??= {
  matchMedia: () => ({
    matches: false,
    addEventListener() {
      // The screen size never changes outside a browser.
    },
    removeEventListener() {
      // The screen size never changes outside a browser.
    },
  }),
};
