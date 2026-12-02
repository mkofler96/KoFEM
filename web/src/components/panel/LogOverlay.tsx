// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { WorkerLogEntry } from "../../hooks/useWorkerLogs";
import { useT } from "../../i18n/useLocale";
import { progressMessages } from "../../i18n/messages/progress";
import { meshMessages } from "../../i18n/messages/mesh";
import styles from "./Panel.module.css";

// A run's log over the whole viewport (KOF-540). It is a modal <dialog>: the
// app beneath stays mounted and untouched but inert, so keyboard focus cannot
// reach it, and closing (the button or Escape) returns the user to the same
// panel, scroll position and view.
export function LogOverlay({
  logs,
  onClose,
}: {
  logs: WorkerLogEntry[];
  onClose: () => void;
}) {
  const text = useT(progressMessages);
  const meshText = useT(meshMessages);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  // The dialog closes first, so the app beneath is no longer inert when the
  // card hands focus back to its "Show logs" link.
  const close = useRef(onClose);
  close.current = () => {
    dialogRef.current?.close();
    onClose();
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null)
      throw new Error("The log overlay's dialog is not mounted");
    dialog.showModal();
    closeRef.current?.focus();
    // Captured, so the Escape that closes the overlay does not also reach
    // the viewport's own Escape (clearing a pick) beneath it. Prevented, so
    // the dialog closes through the panel's state, not on its own.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Follow a log that is still growing. Its own scroll only: nothing beneath
  // may move.
  useEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [logs]);

  return createPortal(
    <dialog
      ref={dialogRef}
      className={styles.logOverlay}
      aria-label={text.logsTitle}
      data-testid="log-overlay"
    >
      <div className={styles.logOverlayHeader}>
        <span>{text.logsTitle}</span>
        <button
          ref={closeRef}
          type="button"
          className={styles.logOverlayClose}
          aria-label={text.closeLogs}
          title={text.closeLogs}
          onClick={() => close.current()}
        >
          ✕
        </button>
      </div>
      <div ref={bodyRef} className={styles.logOverlayBody} tabIndex={0}>
        {logs.length === 0 ? (
          <div className={styles.logEmpty}>{meshText.waiting}</div>
        ) : (
          logs.map((entry) => (
            <div key={entry.id} className={styles.logLine}>
              {entry.text}
            </div>
          ))
        )}
      </div>
    </dialog>,
    document.body,
  );
}
