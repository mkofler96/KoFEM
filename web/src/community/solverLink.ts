// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Analyse in KoFEM" on a design's page: `/app/?design=<file address>` opens
// that STEP file in the solver.

import { API_PATH } from "./contract";

const PARAMETER = "design";

export function solverUrl(file: string): string {
  return `/app/?${new URLSearchParams({ [PARAMETER]: file })}`;
}

/**
 * The community file the solver's address names, or null without one. Any
 * other address is refused: a link must not make the app load a file from
 * elsewhere.
 */
export function linkedDesignFile(search: string): string | null {
  const file = new URLSearchParams(search).get(PARAMETER);
  if (file === null) return null;
  const base = "https://kofem.invalid";
  const url = new URL(file, base);
  if (url.origin !== base || !url.pathname.startsWith(`${API_PATH}/designs/`))
    throw new Error(`"${file}" is not a file of KoFEM community`);
  return url.pathname;
}
