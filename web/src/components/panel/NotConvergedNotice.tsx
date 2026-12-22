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

// What Results and the Optimize panel show for a design that did not
// converge. A run that stopped at its iteration limit (KOF-412) gets the
// warning and the way out: run again with a higher limit. A run the user
// cancelled (KOF-629) says where it was cancelled, also when reopened from a
// file, and gets Run again with the same limit (KOF-666). A design cut
// between load and supports (a level set, or a crisp SIMP design) gets its
// warning in either case.
// Renders nothing for a converged run.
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
  // More iterations do not join a broken load path again; the notice says
  // what does: a smaller length scale for a level set (KOF-629), a filter
  // that spans more of the mesh for a crisp SIMP design (KOF-249).
  const broken = loadPathBrokenNotice(run, intl);
  const brokenBanner = broken !== null && (
    <div
      className={styles.errorBanner}
      role="alert"
      data-testid="topopt-load-path-broken"
    >
      {broken}
    </div>
  );
  if (run.outcome === "cancelled")
    return (
      <>
        <div
          className={styles.warnNotice}
          role="status"
          data-testid="topopt-cancelled-notice"
        >
          <span>{notice}</span>
          <button
            className={styles.outlineBtn}
            data-testid="topopt-cancelled"
            disabled={gate.blocked}
            title={gate.reason}
            onClick={onRerun}
          >
            {text.runAgainSame}
          </button>
        </div>
        {brokenBanner}
      </>
    );
  if (broken !== null) return brokenBanner;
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
