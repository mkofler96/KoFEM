// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  notConvergedNotice,
  raisedIterationLimit,
  type TopOptConvergence,
} from "../../lib/topOptConvergence";
import { useRunGate } from "../../hooks/useRunGate";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { formatSignificant } from "../../i18n/numbers";
import { optimizeMessages } from "../../i18n/messages/optimize";
import styles from "./Panel.module.css";

// What Results and the Optimize panel show for a design that did not
// converge. A run that stopped at its iteration limit (KOF-412) gets the
// warning and the way out: run again with a higher limit. A run the user
// cancelled (KOF-629) gets Run again with the same limit, and the sentence
// saying where it was cancelled on hover: the user has just cancelled it, and
// the chart's header says it too. A level set cut between load and supports
// gets its warning in either case. Renders nothing for a converged run.
export function NotConvergedNotice({
  run,
  onRerun,
}: {
  run: TopOptConvergence & { loadPathBroken?: boolean; lengthScale?: number };
  onRerun: () => void;
}) {
  const notice = notConvergedNotice(run);
  const gate = useRunGate("optimize");
  const text = useT(optimizeMessages);
  const intl = useIntlTag();
  const broken = run.loadPathBroken === true;
  if (broken && run.lengthScale === undefined)
    throw new Error(
      "NotConvergedNotice: a design with a broken load path must carry its length scale",
    );
  // More iterations do not join a broken load path again, a smaller length
  // scale does (KOF-629).
  const brokenBanner = broken && run.lengthScale !== undefined && (
    <div
      className={styles.errorBanner}
      role="alert"
      data-testid="topopt-load-path-broken"
    >
      {text.loadPathBroken(`${formatSignificant(run.lengthScale, 3, intl)} mm`)}
    </div>
  );
  if (run.outcome === "cancelled")
    return (
      <>
        <button
          className={styles.outlineBtn}
          data-testid="topopt-cancelled"
          disabled={gate.blocked}
          title={gate.blocked ? gate.reason : (notice ?? undefined)}
          onClick={onRerun}
        >
          {text.runAgainSame}
        </button>
        {brokenBanner}
      </>
    );
  if (broken) return brokenBanner;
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
