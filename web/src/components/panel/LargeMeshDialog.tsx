// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import { formatEstimate } from "../../lib/meshEstimate";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { dialogMessages } from "../../i18n/messages/dialogs";
import { meshMessages } from "../../i18n/messages/mesh";
import styles from "../CgContinuationDialog.module.css";

// Asked before a mesh of more elements than a browser is likely to finish
// (lib/meshEstimate), most often a typo in the element size (KOF-618).
export function LargeMeshDialog({
  elements,
  onAnswer,
}: {
  elements: number;
  onAnswer: (meshAnyway: boolean) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const text = useT(meshMessages);
  const dialogText = useT(dialogMessages);
  const intlTag = useIntlTag();
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) throw new Error("Large mesh dialog did not mount");
    if (!dialog.open) dialog.showModal();
    cancelRef.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby="large-mesh-question"
      onCancel={(event) => {
        event.preventDefault();
        onAnswer(false);
      }}
    >
      <p id="large-mesh-question">
        {text.largeMesh(formatEstimate(elements, intlTag))}
      </p>
      <div className={styles.actions}>
        <button ref={cancelRef} type="button" onClick={() => onAnswer(false)}>
          {dialogText.cancel}
        </button>
        <button type="button" onClick={() => onAnswer(true)}>
          {text.meshAnyway}
        </button>
      </div>
    </dialog>
  );
}
