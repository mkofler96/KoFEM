// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useId } from "react";
import { useT } from "../../i18n/useLocale";
import { loadCaseMessages } from "../../i18n/messages/loadCases";
import { useModelStore } from "../../store/modelStore";
import styles from "./Panel.module.css";

// Which load case's result is shown (KOF-685); nothing in a model with one.
export function LoadCasePicker() {
  const loadCases = useModelStore((s) => s.loadCases);
  const activeLoadCaseId = useModelStore((s) => s.activeLoadCaseId);
  const results = useModelStore((s) => s.loadCaseResults);
  const selectLoadCase = useModelStore((s) => s.selectLoadCase);
  const text = useT(loadCaseMessages);
  const id = useId();
  if (activeLoadCaseId === null) return null;
  return (
    <div className={styles.formRow}>
      <label className={styles.formLabel} htmlFor={id}>
        {text.loadCase}
      </label>
      <select
        id={id}
        className={styles.formSelect}
        data-testid="load-case-picker"
        value={activeLoadCaseId}
        onChange={(e) => selectLoadCase(Number(e.target.value))}
      >
        {loadCases.map((loadCase) => (
          <option
            key={loadCase.id}
            value={loadCase.id}
            // A refinement study solves the shown case only.
            disabled={
              results.length > 0 &&
              !results.some((r) => r.loadCaseId === loadCase.id)
            }
          >
            {loadCase.name}
          </option>
        ))}
      </select>
    </div>
  );
}
