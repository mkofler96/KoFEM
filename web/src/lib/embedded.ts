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

/** The model's axis that points up on screen (lib/upAxis). */
export type UpAxis = "y" | "z";

/** The axis a host's address asks for, as `?embed&up=z`; y when it names none. */
export function upAxisIn(search: string): UpAxis {
  const up = new URLSearchParams(search).get("up");
  if (up === null) return "y";
  if (up !== "y" && up !== "z")
    throw new Error(`KoFEM can show y or z up, not up=${up}`);
  return up;
}

/** The host's, or y for the app in a tab of its own. Throws for another axis. */
export const hostUpAxis = (): UpAxis =>
  EMBEDDED ? upAxisIn(window.location.search) : "y";
