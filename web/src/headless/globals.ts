// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The browser globals the store reads while its modules load. main.ts imports
// this first.

Object.assign(globalThis, {
  localStorage: {
    getItem: () => null,
    setItem() {
      // Nothing is kept between runs.
    },
    removeItem() {
      // Nothing is kept between runs.
    },
  },
  window: {
    location: { search: "" },
    // Analytics wait for a consent that nobody gives here (lib/analytics).
    addEventListener() {
      // No event comes.
    },
    matchMedia: () => ({
      matches: false,
      addEventListener() {
        // There is no screen to change.
      },
      removeEventListener() {
        // There is no screen to change.
      },
    }),
  },
});
// Its own parent, as a page in no frame (lib/embedded).
Object.assign(window, { parent: window });
