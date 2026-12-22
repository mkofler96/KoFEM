// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// KOF-661: asked before the first solve in a browser, and again when the
// Terms of Use change (TERMS_VERSION).

import { useEffect, useRef } from "react";
import { answerTerms, useTermsGate } from "../store/termsGate";
import { useT } from "../i18n/useLocale";
import { dialogMessages } from "../i18n/messages/dialogs";
import styles from "./CgContinuationDialog.module.css";

export function TermsDialog() {
  const pending = useTermsGate((s) => s.pending);
  return pending ? <TermsPrompt /> : null;
}

function TermsPrompt() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const text = useT(dialogMessages);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) throw new Error("Terms of Use dialog did not mount");
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="terms-title"
      aria-describedby="terms-body"
      onCancel={(event) => {
        event.preventDefault();
        answerTerms(false);
      }}
    >
      <h2 id="terms-title">{text.termsTitle}</h2>
      <p id="terms-body">{text.termsBody}</p>
      <p>
        <a href="/terms/" target="_blank" rel="noopener">
          {text.termsLink}
        </a>
      </p>
      <div className={styles.actions}>
        <button
          ref={cancelRef}
          type="button"
          onClick={() => answerTerms(false)}
        >
          {text.cancel}
        </button>
        <button
          type="button"
          className={styles.continue}
          onClick={() => answerTerms(true)}
        >
          {text.termsAgree}
        </button>
      </div>
    </dialog>
  );
}
