// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../store/modelStore";
import { linkedDesignFile } from "./solverLink";

/** Imports the community file the solver's address names, if it names one. */
export async function openLinkedDesign(
  importCadFile: (file: File) => Promise<boolean>,
  signal: AbortSignal,
): Promise<void> {
  try {
    const path = linkedDesignFile(window.location.search);
    if (path === null) return;
    const response = await fetch(path, { signal });
    if (!response.ok)
      throw new Error(
        `KoFEM community did not send the design (HTTP ${response.status})`,
      );
    const name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
    const file = new File([await response.blob()], name);
    if (!signal.aborted) await importCadFile(file);
  } catch (err) {
    if (signal.aborted) return;
    useModelStore
      .getState()
      .setStepImportError(err instanceof Error ? err.message : String(err));
  }
}
