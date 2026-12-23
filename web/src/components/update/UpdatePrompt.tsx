// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { reloadToUpdate, useOffline } from "../../lib/offline";
import { confirmLeave, stayOnPage } from "../../lib/unsavedWork";
import { useT } from "../../i18n/useLocale";
import { offlineMessages } from "../../i18n/messages/offline";
import styles from "./UpdatePrompt.module.css";

export function UpdatePrompt() {
  const update = useOffline((s) => s.update);
  const text = useT(offlineMessages);
  if (update === "none") return null;

  function handleReload() {
    if (!confirmLeave(text.confirmReload)) return;
    reloadToUpdate().catch((error: unknown) => {
      stayOnPage();
      console.error(error);
      window.alert((error as Error).message);
    });
  }

  return (
    <div className={styles.prompt} role="status" data-testid="update-prompt">
      <span>{update === "ready" ? text.updateReady : text.updateMismatch}</span>
      <button className={styles.reload} onClick={handleReload}>
        {text.reload}
      </button>
    </div>
  );
}
