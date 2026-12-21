// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useT } from "../../i18n/useLocale";
import { solveMessages } from "../../i18n/messages/solve";
import type { Check } from "../../lib/preflight";
import { HintIcon } from "./HintIcon";
import styles from "./Panel.module.css";

const TICK = (
  <svg viewBox="0 0 8 8" width="7" height="7" aria-hidden="true">
    <path
      d="M1.5 4L3 5.5L6.5 2"
      stroke="currentColor"
      strokeWidth="1.8"
      fill="none"
      strokeLinecap="round"
    />
  </svg>
);

const CROSS = (
  <svg viewBox="0 0 8 8" width="6" height="6" aria-hidden="true">
    <path
      d="M2 2l4 4M6 2L2 6"
      stroke="currentColor"
      strokeWidth="1.6"
      fill="none"
      strokeLinecap="round"
    />
  </svg>
);

const PENDING = (
  <svg viewBox="0 0 8 8" width="6" height="6" aria-hidden="true">
    <circle cx="4" cy="4" r="2.5" fill="none" stroke="currentColor" />
  </svg>
);

// The readiness list a study shows before it runs: one badge per check, green
// tick when it holds, amber cross when it does not, a ring while it is still
// being checked. A row that offers a fix shows it as a button (KOF-633).
export function PreflightChecks({ checks }: { checks: Check[] }) {
  const text = useT(solveMessages);
  return (
    <>
      <div className={styles.sectionLabel}>{text.preflight}</div>
      {checks.map(({ ok, label, detail, action }) => (
        <div
          key={label}
          className={styles.checkRow}
          data-testid={
            ok === null ? "check-pending" : ok ? "check-ok" : "check-fail"
          }
        >
          <span
            className={
              ok === null
                ? styles.checkPending
                : ok
                  ? styles.checkOk
                  : styles.checkFail
            }
            aria-label={
              ok === null
                ? text.checkPending
                : ok
                  ? text.checkPassed
                  : text.checkFailed
            }
          >
            {ok === null ? PENDING : ok ? TICK : CROSS}
          </span>
          <span className={styles.checkLabel}>
            {label}
            {detail !== undefined && (
              <HintIcon symbol="ⓘ" hint={detail} tone="hint" />
            )}
            {action !== undefined && (
              <button
                type="button"
                className={styles.checkAction}
                disabled={action.disabled}
                onClick={action.run}
              >
                {action.label}
              </button>
            )}
          </span>
        </div>
      ))}
    </>
  );
}
