// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Apart from lib/embed.ts, which loads the model store: main.tsx asks this
// before the language has arrived (KOF-470).

/** True inside a host's page, false for the app in a tab of its own. */
export const EMBEDDED =
  typeof document !== "undefined" &&
  window.parent !== window &&
  new URLSearchParams(window.location.search).has("embed");

/** The host's language, as `?embed&lang=de`; null when it names none. */
export const HOST_LANGUAGE = EMBEDDED
  ? new URLSearchParams(window.location.search).get("lang")
  : null;
