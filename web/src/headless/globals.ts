// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The browser globals the store reads while its modules load. main.ts imports
// this first.

const nothing = () => undefined;

Object.assign(globalThis, {
  localStorage: { getItem: () => null, setItem: nothing, removeItem: nothing },
  window: {
    location: { search: "" },
    addEventListener: nothing,
    matchMedia: () => ({
      matches: false,
      addEventListener: nothing,
      removeEventListener: nothing,
    }),
  },
});
// Its own parent, as a page in no frame (lib/embedded).
Object.assign(window, { parent: window });
