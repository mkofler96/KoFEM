// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import {
  closeLoadFailure,
  useLoadFailure,
  type LoadFailure,
} from "../store/loadFailure";
import { useT } from "../i18n/useLocale";
import { topbarMessages } from "../i18n/messages/topbar";
import styles from "./CgContinuationDialog.module.css";

// Load analysis refused a file (KOF-632): said in the app's own dialog, not a
// browser alert, with the reader's reason folded away for a problem report.
export function LoadFailedDialog() {
  const failure = useLoadFailure((s) => s.failure);
  return failure ? <FailurePrompt failure={failure} /> : null;
}

function FailurePrompt({ failure }: { failure: LoadFailure }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const text = useT(topbarMessages);
  const { leftOff } = failure;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) throw new Error("Load failure dialog did not mount");
    if (!dialog.open) dialog.showModal();
    okRef.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="load-failed-title"
      aria-describedby={leftOff.length > 0 ? "load-failed-left-off" : undefined}
      data-testid="load-failed-dialog"
      onCancel={(event) => {
        event.preventDefault();
        closeLoadFailure();
      }}
    >
      <h2 id="load-failed-title">{failure.title}</h2>
      {leftOff.length > 0 && (
        <ul id="load-failed-left-off" className={styles.list}>
          {leftOff.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {failure.detail !== null && (
        <details>
          <summary>{text.loadFailedDetails}</summary>
          <p data-testid="load-failed-detail">{failure.detail}</p>
        </details>
      )}
      <div className={styles.actions}>
        <button ref={okRef} type="button" onClick={closeLoadFailure}>
          {text.ok}
        </button>
      </div>
    </dialog>
  );
}
