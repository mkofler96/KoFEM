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

// The warning for an optimization that stopped at its iteration limit
// (KOF-412), with the way out: run again with a higher limit; or for one the
// user cancelled (KOF-629), with the same limit. Renders nothing for a
// converged run.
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
  // A level set cut between load and supports (KOF-629): more iterations do
  // not join it again, a smaller length scale does. A cancelled design keeps
  // its cancelled mark with it: it never converged either.
  const broken = run.loadPathBroken === true;
  if (broken && run.lengthScale === undefined)
    throw new Error(
      "NotConvergedNotice: a design with a broken load path must carry its length scale",
    );
  const brokenBanner = broken && run.lengthScale !== undefined && (
    <div
      className={styles.errorBanner}
      role="alert"
      data-testid="topopt-load-path-broken"
    >
      {text.loadPathBroken(`${formatSignificant(run.lengthScale, 3, intl)} mm`)}
    </div>
  );
  const showNotice = notice !== null && (!broken || run.cancelled === true);
  return (
    <>
      {showNotice && (
        <div
          className={styles.warnNotice}
          role="status"
          data-testid={
            run.cancelled === true ? "topopt-cancelled" : "topopt-not-converged"
          }
        >
          <span>{notice}</span>
          <button
            className={styles.outlineBtn}
            disabled={gate.blocked}
            title={gate.reason}
            onClick={onRerun}
          >
            {run.cancelled === true
              ? text.runAgainSame
              : text.runAgain(raisedIterationLimit(run.iterations))}
          </button>
        </div>
      )}
      {brokenBanner}
    </>
  );
}
