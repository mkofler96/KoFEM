// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Deleting a support, load, tie, contact, coupling or interface asks first.
// "Don't ask again" lasts until the page reloads, so it is kept here and not
// in the model or a saved file.

import { create } from "zustand";

export interface DeleteRequest {
  name: string;
  run: () => void;
  // What deleting it removes with it, named in the question (KOF-627): the
  // supports and loads on a coupling's reference point.
  also: string[];
}

interface ConfirmDeleteState {
  pending: DeleteRequest | null;
  skipForSession: boolean;
}

export const useConfirmDelete = create<ConfirmDeleteState>(() => ({
  pending: null,
  skipForSession: false,
}));

// Delete `name`, and with it `also`, now if the user turned the question off,
// else ask.
export function requestDelete(
  name: string,
  run: () => void,
  also: string[] = [],
): void {
  const { pending, skipForSession } = useConfirmDelete.getState();
  if (skipForSession) {
    run();
    return;
  }
  if (pending)
    throw new Error(
      `cannot ask to delete ${name}: already asking about ${pending.name}`,
    );
  useConfirmDelete.setState({ pending: { name, run, also } });
}

export function answerDelete(confirmed: boolean, dontAskAgain: boolean): void {
  const { pending } = useConfirmDelete.getState();
  if (!pending) throw new Error("no delete is waiting for an answer");
  useConfirmDelete.setState({
    pending: null,
    skipForSession: confirmed && dontAskAgain,
  });
  if (confirmed) pending.run();
}
