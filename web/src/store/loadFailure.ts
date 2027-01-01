// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Why the last Load analysis failed, shown in the app's own dialog
// (LoadFailedDialog, KOF-632) until the user closes it. Not part of the
// model: the model the user had open stays as it was.

import { create } from "zustand";
import { NotKofemFileError } from "../lib/notKofemFile";
import { tr } from "../i18n/useLocale";
import { topbarMessages } from "../i18n/messages/topbar";

export interface LoadFailure {
  // What the user reads: "Not a KoFEM file (.vtu or .zip)", or why a KoFEM
  // file could not be opened.
  title: string;
  // The reader's own reason for a file that is not a KoFEM file, for a
  // problem report; null when the title already gives the reason.
  detail: string | null;
  // What a host sent that the open part is without (lib/embed), one line each.
  leftOff: string[];
}

export const useLoadFailure = create<{ failure: LoadFailure | null }>(() => ({
  failure: null,
}));

export const reasonOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

// What to tell the user about a failed load.
export function loadFailureOf(err: unknown): LoadFailure {
  const text = tr(topbarMessages);
  if (err instanceof NotKofemFileError)
    return { title: text.notKofemFile, detail: err.detail, leftOff: [] };
  return {
    title: text.loadFailed(reasonOf(err)),
    detail: null,
    leftOff: [],
  };
}

export function showLoadFailure(err: unknown): void {
  useLoadFailure.setState({ failure: loadFailureOf(err) });
}

/** The part is open, but without what `leftOff` names. */
export function showLeftOff(leftOff: string[]): void {
  const title = tr(topbarMessages).hostPartIncomplete;
  useLoadFailure.setState({ failure: { title, detail: null, leftOff } });
}

export function closeLoadFailure(): void {
  useLoadFailure.setState({ failure: null });
}
