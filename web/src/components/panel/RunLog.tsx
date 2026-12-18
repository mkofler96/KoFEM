// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useEffect, useRef } from "react";
import type { WorkerLogEntry } from "../../hooks/useWorkerLogs";
import { useT } from "../../i18n/useLocale";
import { meshMessages } from "../../i18n/messages/mesh";
import { progressMessages } from "../../i18n/messages/progress";
import styles from "./Panel.module.css";

export function LogToggle({
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const text = useT(progressMessages);
  return (
    <button
      type="button"
      className={styles.progressLogToggle}
      aria-expanded={open}
      onClick={() => setOpen(!open)}
    >
      {open ? text.hideLog : text.showLog}
    </button>
  );
}

export function RunLog({ logs }: { logs: WorkerLogEntry[] }) {
  const text = useT(meshMessages);
  const ref = useRef<HTMLDivElement | null>(null);
  // Its own scroll only: the panel around it must not move.
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);
  return (
    <div ref={ref} className={styles.progressLog} data-testid="progress-log">
      {logs.length === 0 ? (
        <div className={styles.logEmpty}>{text.waiting}</div>
      ) : (
        logs.map((entry) => <div key={entry.id}>{entry.text}</div>)
      )}
    </div>
  );
}
