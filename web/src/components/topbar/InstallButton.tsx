// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { installApp, useOffline } from "../../lib/offline";
import { useT } from "../../i18n/useLocale";
import { offlineMessages } from "../../i18n/messages/offline";
import topBarStyles from "./TopBar.module.css";

// Installs KoFEM as an app (KOF-395). Shown only while the browser offers
// installation: Chromium-based browsers, and not once installed.
export function InstallButton() {
  const offered = useOffline((s) => s.install !== null);
  const text = useT(offlineMessages);
  if (!offered) return null;
  return (
    <button
      className={topBarStyles.iconBtn}
      title={text.install}
      aria-label={text.install}
      data-testid="install-app"
      onClick={() => {
        installApp().catch((error: unknown) => console.error(error));
      }}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
        <rect
          x="2"
          y="2.5"
          width="12"
          height="9"
          rx="1"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <path
          d="M8 5v4M8 9L6.3 7.3M8 9l1.7-1.7M5.5 14h5"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
