// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import {
  AVERAGING_METHODS,
  parsePercent,
  type AveragingMethod,
} from "../../lib/resultAveraging";
import { NODAL_RESULTS_THEORY_HREF } from "../../lib/siteLinks";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { formatExact } from "../../i18n/numbers";
import { resultsMessages } from "../../i18n/messages/results";
import { HintIcon } from "./HintIcon";
import styles from "./Panel.module.css";

export function StressAveragingSection({ bodies }: { bodies: number }) {
  const averaging = useModelStore((s) => s.resultAveraging);
  const setAveraging = useModelStore((s) => s.setResultAveraging);
  const text = useT(resultsMessages);
  const intl = useIntlTag();
  // The threshold as typed, kept until the field loses focus, so a decimal
  // separator typed last is not swallowed by the value it already reads as.
  const [draft, setDraft] = useState<string | null>(null);
  const typed =
    draft ?? formatExact(Math.round(averaging.threshold * 1000) / 10, intl);
  const label: Record<AveragingMethod, string> = {
    element: text.averagingByElement,
    patch: text.averagingPatch,
    mean: text.averagingMean,
    none: text.averagingNone,
  };
  const averaged = averaging.method !== "none";
  return (
    <>
      <div className={styles.sectionLabel}>
        {text.averaging}
        <HintIcon symbol="ⓘ" hint={text.averagingMethodHint} tone="hint" />
      </div>
      <select
        className={`${styles.formSelect} ${styles.averagingSelect}`}
        data-testid="nodal-averaging"
        aria-label={text.averaging}
        value={averaging.method}
        onChange={(e) =>
          setAveraging({
            ...averaging,
            method: e.target.value as AveragingMethod,
          })
        }
      >
        {AVERAGING_METHODS.map((method) => (
          <option key={method} value={method}>
            {label[method]}
          </option>
        ))}
      </select>
      {averaged && (
        <>
          <label className={styles.formRow}>
            <span className={styles.formLabel}>
              {text.averagingThresholdLabel}
              <HintIcon
                symbol="ⓘ"
                hint={text.averagingThresholdHint}
                tone="hint"
              />
            </span>
            <input
              className={styles.formInput}
              type="text"
              inputMode="decimal"
              data-testid="averaging-threshold"
              aria-label={text.averagingThreshold}
              aria-invalid={parsePercent(typed) === null}
              value={typed}
              onChange={(e) => {
                const next = e.target.value;
                setDraft(next);
                const value = parsePercent(next);
                if (value !== null)
                  setAveraging({ ...averaging, threshold: value / 100 });
              }}
              onBlur={() => setDraft(null)}
            />
          </label>
          {bodies > 1 && (
            <label className={styles.formRow}>
              <input
                type="checkbox"
                data-testid="averaging-across-bodies"
                checked={averaging.acrossBodies}
                onChange={(e) =>
                  setAveraging({ ...averaging, acrossBodies: e.target.checked })
                }
              />
              <span>{text.averagingAcrossBodies}</span>
            </label>
          )}
        </>
      )}
      <a
        className={`${styles.linkBtn} ${styles.averagingTheoryLink}`}
        data-testid="averaging-theory-link"
        href={NODAL_RESULTS_THEORY_HREF}
        target="_blank"
        rel="noopener"
      >
        {text.averagingLearnMore}
      </a>
    </>
  );
}
