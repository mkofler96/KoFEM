// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { failureHint, useEngineStatus } from "../../store/engineStore";
import { retryEngine } from "../../workers/sharedWorker";
import { useT } from "../../i18n/useLocale";
import { statusMessages } from "../../i18n/messages/shell";
import styles from "./StatusBar.module.css";

const mb = (bytes: number) => Math.round(bytes / 1e6);

// The solver engine's readiness (KOF-263). Import, mesh and solve wait on it.
// `failureOnly` (the start screen, KOF-529) shows a failed engine and its
// Retry, and nothing while it loads or once it is ready.
export function EngineStatus({ failureOnly }: { failureOnly: boolean }) {
  const { phase, loaded, total, failure, wasReady } = useEngineStatus();
  const text = useT(statusMessages);

  if (phase === "idle") return null;

  if (phase === "failed" && failure)
    return (
      <span
        className={`${styles.engineChip} ${styles.engineFailed}`}
        data-testid="engine-error"
        data-phase={phase}
        role="alert"
        title={failure.detail}
      >
        <span className={styles.failDot} />
        <span>
          {text.engineFailed}
          <span className={styles.engineHint}>: {failureHint(failure)}</span>
        </span>
        <button className={styles.engineRetry} onClick={retryEngine}>
          {text.retry}
        </button>
      </span>
    );

  if (failureOnly) return null;

  if (phase === "ready")
    return (
      <span
        className={styles.engineChip}
        data-testid="engine-status"
        data-phase={phase}
      >
        <span className={styles.okDot} />
        {text.engineReady}
      </span>
    );

  // Every start after the first is the restart a mesh triggers, from cache.
  const downloading = phase === "downloading" && !wasReady && total > 0;
  const label = wasReady
    ? text.engineRestarting
    : downloading
      ? text.engineLoading(mb(loaded), mb(total))
      : text.engineStarting;
  return (
    <span
      className={`${styles.engineChip} ${styles.engineLoading}`}
      data-testid="engine-status"
      data-phase={phase}
    >
      <span className={styles.engineTrack}>
        <span
          data-testid="engine-fill"
          className={`${styles.engineFill} ${downloading ? "" : styles.engineFillBusy}`}
          style={{ width: downloading ? `${(100 * loaded) / total}%` : "100%" }}
        />
      </span>
      {label}
    </span>
  );
}
