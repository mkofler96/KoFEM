// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-661: a solve, optimization or study starts only once the user has
// accepted the current Terms of Use. The question is answered by TermsDialog.

import { create } from "zustand";
import {
  recordAcceptance,
  termsAccepted,
  type TermsStorage,
} from "../lib/terms";

interface WaitingRun {
  run: () => void;
  declined: () => void;
}

interface TermsGateState {
  // The run waiting for an answer.
  pending: WaitingRun | null;
  // Agreed on this page in a browser that would not store it: the user is
  // not asked again until the page reloads.
  acceptedThisPage: boolean;
}

export const useTermsGate = create<TermsGateState>(() => ({
  pending: null,
  acceptedThisPage: false,
}));

// Start `run` now if the Terms are accepted, else ask; `declined` runs when the
// user does not agree. A run asked for while the question is open is not
// started: the click that asked is still waiting.
export function requireTerms(
  run: () => void,
  storage: TermsStorage = localStorage,
  declined: () => void = () => {},
): void {
  const { pending, acceptedThisPage } = useTermsGate.getState();
  if (acceptedThisPage || termsAccepted(storage)) {
    run();
    return;
  }
  if (pending) return;
  useTermsGate.setState({ pending: { run, declined } });
}

export function answerTerms(
  agreed: boolean,
  storage: TermsStorage = localStorage,
): void {
  const { pending } = useTermsGate.getState();
  if (!pending) throw new Error("no run is waiting for the Terms of Use");
  if (!agreed) {
    useTermsGate.setState({ pending: null });
    pending.declined();
    return;
  }
  let stored = true;
  try {
    recordAcceptance(storage, new Date());
  } catch {
    stored = false;
  }
  useTermsGate.setState({ pending: null, acceptedThisPage: !stored });
  pending.run();
}
