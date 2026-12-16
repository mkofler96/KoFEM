// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  useRunLogOpen,
  type LogChannel,
  type WorkerLogEntry,
} from "../../hooks/useWorkerLogs";
import { LogToggle, RunLog } from "./RunLog";
import styles from "./Panel.module.css";

// The log of a run that has no progress card. Renders nothing until the run
// starts or writes its first line.
export function LogSection({
  channel,
  logs,
  busy,
}: {
  channel: LogChannel;
  logs: WorkerLogEntry[];
  busy: boolean;
}) {
  const [open, setOpen] = useRunLogOpen(channel);
  if (logs.length === 0 && !busy) return null;
  return (
    <div className={styles.progressCard}>
      <LogToggle open={open} setOpen={setOpen} />
      {open && <RunLog logs={logs} />}
    </div>
  );
}
