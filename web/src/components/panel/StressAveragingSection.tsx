// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../../store/modelStore";
import {
  AVERAGING_METHODS,
  type AveragingMethod,
} from "../../lib/resultAveraging";
import { NODAL_RESULTS_THEORY_HREF } from "../../lib/siteLinks";
import { useT } from "../../i18n/useLocale";
import { resultsMessages } from "../../i18n/messages/results";
import styles from "./Panel.module.css";

// How a stress field is taken from the elements to the nodes it is plotted at
// (KOF-428): patch recovery, the mean, or each element's own values; the
// share of the field's range up to which a node is averaged; and whether
// bodies are averaged together. Shown for the fields given per element.
export function StressAveragingSection({ bodies }: { bodies: number }) {
  const averaging = useModelStore((s) => s.resultAveraging);
  const setAveraging = useModelStore((s) => s.setResultAveraging);
  const text = useT(resultsMessages);
  // The threshold as typed, in percent: committed when it is a share from 0
  // to 100, flagged as invalid until then.
  const [draft, setDraft] = useState<string | null>(null);
  const percent = String(Math.round(averaging.threshold * 1000) / 10);
  const typed = draft ?? percent;
  const typedValue = Number(typed);
  const typedValid =
    typed.trim() !== "" &&
    Number.isFinite(typedValue) &&
    typedValue >= 0 &&
    typedValue <= 100;
  const label: Record<AveragingMethod, string> = {
    patch: text.averagingPatch,
    mean: text.averagingMean,
    none: text.averagingNone,
  };
  const averaged = averaging.method !== "none";
  return (
    <>
      <div className={styles.sectionLabel}>{text.averaging}</div>
      <select
        className={styles.formSelect}
        style={{ marginBottom: 8 }}
        data-testid="nodal-averaging"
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
      {averaged ? (
        <>
          <label className={styles.formRow}>
            <span className={styles.formLabel}>{text.averagingThreshold}</span>
            <input
              className={styles.formInput}
              type="number"
              min={0}
              max={100}
              step={5}
              data-testid="averaging-threshold"
              aria-invalid={!typedValid}
              value={typed}
              onChange={(e) => {
                const next = e.target.value;
                setDraft(next);
                const value = Number(next);
                if (
                  next.trim() !== "" &&
                  Number.isFinite(value) &&
                  value >= 0 &&
                  value <= 100
                ) {
                  setAveraging({ ...averaging, threshold: value / 100 });
                  setDraft(null);
                }
              }}
              onBlur={() => setDraft(null)}
            />
          </label>
          <div className={styles.formNote} style={{ marginBottom: 8 }}>
            {text.averagingThresholdNote}
          </div>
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
      ) : (
        <div className={styles.formNote} style={{ marginBottom: 8 }}>
          {text.averagingNoneNote}
        </div>
      )}
      <a
        className={styles.linkBtn}
        style={{ display: "inline-block", marginBottom: 12 }}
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
