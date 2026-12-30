// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useT } from "../../i18n/useLocale";
import { viewportMessages } from "../../i18n/messages/viewport";
import styles from "./HostPartLoading.module.css";

// Over the whole workspace, and not in a panel: on a phone those are closed
// (KOF-682).
export function HostPartLoading() {
  const text = useT(viewportMessages);
  return (
    <p className={styles.loading} role="status" data-testid="host-part-loading">
      <span className={styles.spinner} aria-hidden="true" />
      {text.loadingGeometry}
    </p>
  );
}
