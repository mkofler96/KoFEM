// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, useRef, useEffect } from "react";
import type { WorkerLogEntry } from "../../hooks/useWorkerLogs";
import { useT } from "../../i18n/useLocale";
import { meshMessages } from "../../i18n/messages/mesh";
import styles from "./Panel.module.css";

// VSCode-style collapsable log panel showing the worker's log stream — used
// by both the mesher (Geometry tab) and the solver (Solve tab) so long-running
// WASM operations report live progress the same way. Renders nothing until
// the operation starts or produces its first line.
export function LogSection({
  logs,
  busy,
}: {
  logs: WorkerLogEntry[];
  busy: boolean;
}) {
  const [open, setOpen] = useState(true);
  const endRef = useRef<HTMLDivElement | null>(null);
  const text = useT(meshMessages);

  useEffect(() => {
    // CSS scroll-behavior does not reach a scroll asked for in script.
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    endRef.current?.scrollIntoView({ behavior: reduce ? "instant" : "smooth" });
  }, [logs]);

  if (logs.length === 0 && !busy) return null;

  return (
    <div className={styles.logSection}>
      <button className={styles.logHeader} onClick={() => setOpen((v) => !v)}>
        <span
          className={`${styles.logChevron} ${open ? styles.logChevronOpen : ""}`}
        >
          ▶
        </span>
        <span>{text.logs}</span>
        {busy && (
          <span className={styles.logSpinner} data-testid="log-busy">
            ●
          </span>
        )}
        {logs.length > 0 && (
          <span className={styles.logBadge}>{logs.length}</span>
        )}
      </button>
      {open && (
        <div className={styles.logBody}>
          {logs.length === 0 ? (
            <div className={styles.logEmpty}>{text.waiting}</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className={styles.logLine}>
                {entry.text}
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>
      )}
    </div>
  );
}
