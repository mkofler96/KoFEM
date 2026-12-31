// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { Fragment, useId } from "react";
import { formatExact, parseDecimal } from "../../i18n/numbers";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { loadCaseMessages } from "../../i18n/messages/loadCases";
import type { LoadCase } from "../../lib/loadCases";
import { useModelStore } from "../../store/modelStore";
import { HintIcon } from "./HintIcon";
import styles from "./Panel.module.css";

/** What the fields hold as typed, by load case; none for one not edited. */
export type WeightDrafts = Record<number, string>;

const isWeight = (typed: string | undefined, intl: string): boolean =>
  typed === undefined || parseDecimal(typed, intl) > 0;

/** Whether every field holds a weight: a run waits for it. */
export const weightsValid = (
  loadCases: readonly LoadCase[],
  drafts: WeightDrafts,
  intl: string,
): boolean => loadCases.every(({ id }) => isWeight(drafts[id], intl));

// The weight of each load case in the mean compliance an optimization
// minimizes (KOF-685); nothing in a model with one case.
export function LoadCaseWeights({
  drafts,
  onDraft,
}: {
  drafts: WeightDrafts;
  onDraft(id: number, typed: string): void;
}) {
  const loadCases = useModelStore((s) => s.loadCases);
  const setLoadCaseWeight = useModelStore((s) => s.setLoadCaseWeight);
  const text = useT(loadCaseMessages);
  const intl = useIntlTag();
  const fieldId = useId();
  if (loadCases.length === 0) return null;
  return (
    <>
      <div className={styles.sectionLabel}>
        {text.weights}
        <HintIcon symbol="ⓘ" hint={text.weightsHint} tone="hint" />
      </div>
      {loadCases.map(({ id, name, weight }) => {
        const valid = isWeight(drafts[id], intl);
        return (
          <Fragment key={id}>
            <div className={styles.formRow}>
              <label
                className={styles.formLabel}
                htmlFor={`${fieldId}-${id}`}
                title={name}
              >
                {name}
              </label>
              <input
                id={`${fieldId}-${id}`}
                className={styles.formInput}
                type="text"
                inputMode="decimal"
                data-testid={`load-case-weight-${id}`}
                value={drafts[id] ?? formatExact(weight, intl)}
                aria-invalid={!valid}
                onChange={(e) => {
                  const typed = e.target.value;
                  onDraft(id, typed);
                  if (isWeight(typed, intl))
                    setLoadCaseWeight(id, parseDecimal(typed, intl));
                }}
              />
            </div>
            {!valid && (
              <div className={styles.fieldError}>{text.weightInvalid}</div>
            )}
          </Fragment>
        );
      })}
    </>
  );
}
