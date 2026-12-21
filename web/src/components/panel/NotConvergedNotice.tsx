// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  loadPathBrokenNotice,
  notConvergedNotice,
  raisedIterationLimit,
  type TopOptConvergence,
} from "../../lib/topOptConvergence";
import { useRunGate } from "../../hooks/useRunGate";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { optimizeMessages } from "../../i18n/messages/optimize";
import styles from "./Panel.module.css";

// The warning for an optimization that stopped at its iteration limit
// (KOF-412), with the way out: run again with a higher limit. Renders nothing
// for a converged run.
export function NotConvergedNotice({
  run,
  onRerun,
}: {
  run: TopOptConvergence & {
    loadPathBroken?: boolean;
    lengthScale?: number;
    levelSet?: Float64Array;
  };
  onRerun: () => void;
}) {
  const notice = notConvergedNotice(run);
  const gate = useRunGate("optimize");
  const text = useT(optimizeMessages);
  const intl = useIntlTag();
  // A design cut between load and supports: more iterations do not join it
  // again, so the notice says what does.
  const broken = loadPathBrokenNotice(run, intl);
  if (broken !== null)
    return (
      <div
        className={styles.errorBanner}
        role="alert"
        data-testid="topopt-load-path-broken"
      >
        {broken}
      </div>
    );
  if (notice === null) return null;
  return (
    <div
      className={styles.warnNotice}
      role="status"
      data-testid="topopt-not-converged"
    >
      <span>{notice}</span>
      <button
        className={styles.outlineBtn}
        disabled={gate.blocked}
        title={gate.reason}
        onClick={onRerun}
      >
        {text.runAgain(raisedIterationLimit(run.iterations))}
      </button>
    </div>
  );
}
