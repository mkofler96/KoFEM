// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useModelStore } from "../../store/modelStore";
import { reloadToUpdate, useOffline } from "../../lib/offline";
import { useT } from "../../i18n/useLocale";
import { offlineMessages } from "../../i18n/messages/offline";
import styles from "./UpdatePrompt.module.css";

// A new release is stored and waits for a reload, or another tab already
// switched to it (KOF-395). The page keeps running its own version until the
// user reloads; the prompt stays until then.
export function UpdatePrompt() {
  const update = useOffline((s) => s.update);
  const text = useT(offlineMessages);
  if (update === "none") return null;

  function handleReload() {
    if (
      useModelStore.getState().hasStarted &&
      !window.confirm(text.confirmReload)
    )
      return;
    reloadToUpdate().catch((error: unknown) => {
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
