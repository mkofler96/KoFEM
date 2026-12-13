// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, type ReactNode } from "react";
import { useModelStore, type Study } from "../../store/modelStore";
import { useSolver } from "../../hooks/useSolver";
import { useRunGate } from "../../hooks/useRunGate";
import { ProgressCard } from "./ProgressCard";
import { PreflightChecks } from "./PreflightChecks";
import {
  isPreconditioner,
  preconditionerName,
  type SolverOption,
} from "../../lib/solve/amg";
import {
  isLoadIncrementCount,
  MAX_LOAD_INCREMENTS,
} from "../../lib/solve/largeDeformation";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { parseDecimal } from "../../i18n/numbers";
import { solveMessages } from "../../i18n/messages/solve";
import { studiesMessages } from "../../i18n/messages/studies";
import { studyName } from "../../store/studySlice";
import { FailureBanner } from "./FailureBanner";
import { ContactStabilisationRow } from "./ContactStabilisationRow";
import styles from "./Panel.module.css";

// One static study: the pre-flight check, the solver settings and the run.
// `header` / `footer` carry the study's own controls.
export function SolvePanel({
  study,
  header,
  footer,
}: {
  study: Study;
  header: ReactNode;
  footer: ReactNode;
}) {
  const {
    solve,
    error,
    setError,
    allOk,
    checks,
    elementOrder,
    solverChoice,
    setSolverMethod,
    largeDeformation,
    setLargeDeformation,
    loadIncrements,
    setLoadIncrements,
    solverNote,
    logs,
  } = useSolver();
  // The increment count as typed: the store takes it once it is valid.
  const [incrementsDraft, setIncrementsDraft] = useState<string | null>(null);
  const incrementsText = incrementsDraft ?? String(loadIncrements);
  const intl = useIntlTag();
  const incrementsValid = isLoadIncrementCount(
    parseDecimal(incrementsText, intl),
  );
  const gate = useRunGate("solve");
  // A study solves each level with the settings as they are then.
  const settingsLocked = useModelStore(
    (s) => s.activeRun?.kind === "solve" || s.activeRun?.kind === "study",
  );
  const text = useT(solveMessages);
  const studyText = useT(studiesMessages);
  const methodLabel = ({ method, unavailable, recommended }: SolverOption) => {
    const name = preconditionerName(method);
    if (unavailable !== null) return text.methodNotAvailableOption(name);
    return recommended ? text.methodRecommended(name) : name;
  };

  return (
    <div className={styles.panel}>
      <div className={styles.tabContent} data-testid="panel-scroll">
        {header}
        {error && (
          <FailureBanner
            notice={error}
            onClose={() => setError(null)}
            testId="solve-error"
          />
        )}
        <PreflightChecks checks={checks} />

        <div className={styles.sectionLabel} style={{ marginTop: 16 }}>
          {text.solverSettings}
        </div>
        <div className={styles.statRow}>
          <span className={styles.statKey}>{text.step}</span>
          <span className={styles.statVal}>
            {text.staticStep(studyName(studyText, study))}
          </span>
        </div>
        {solverChoice !== null && (
          <div className={styles.formRow}>
            <span className={styles.formLabel}>{text.solver}</span>
            <select
              className={styles.formSelect}
              data-testid="solver-method"
              value={solverChoice.selected.method}
              disabled={settingsLocked}
              onChange={(e) => {
                if (isPreconditioner(e.target.value))
                  setSolverMethod(e.target.value);
              }}
              title={text.solverHint}
            >
              {solverChoice.options.map((option) => (
                <option key={option.method} value={option.method}>
                  {methodLabel(option)}
                </option>
              ))}
            </select>
          </div>
        )}
        {solverNote !== null && (
          <div className={styles.formNote} data-testid="solver-method-note">
            {solverNote}
          </div>
        )}
        <label className={styles.formRow}>
          <span className={styles.formLabel}>{text.largeDeformation}</span>
          <input
            type="checkbox"
            data-testid="large-deformation"
            checked={largeDeformation}
            disabled={settingsLocked}
            onChange={(e) => setLargeDeformation(e.target.checked)}
          />
        </label>
        {largeDeformation && (
          <>
            <div className={styles.formRow}>
              <span className={styles.formLabel}>{text.loadIncrements}</span>
              <input
                className={styles.formInput}
                type="text"
                inputMode="numeric"
                data-testid="load-increments"
                value={incrementsText}
                disabled={settingsLocked}
                aria-invalid={!incrementsValid}
                onChange={(e) => {
                  const typed = e.target.value;
                  setIncrementsDraft(typed);
                  const count = parseDecimal(typed, intl);
                  if (isLoadIncrementCount(count)) setLoadIncrements(count);
                }}
                onBlur={() => setIncrementsDraft(null)}
              />
            </div>
            {!incrementsValid && (
              <p
                className={styles.formNote}
                data-testid="load-increments-invalid"
              >
                {text.loadIncrementsInvalid(MAX_LOAD_INCREMENTS)}
              </p>
            )}
            <ContactStabilisationRow />
          </>
        )}
        <div className={styles.statRow}>
          <span className={styles.statKey}>{text.output}</span>
          <span className={styles.statVal}>U, S, RF</span>
        </div>
        {/* The element order is set with the mesh controls (issue #286) —
            echoed here read-only so the pre-solve summary stays complete. */}
        <div className={styles.statRow}>
          <span className={styles.statKey}>{text.elementOrder}</span>
          <span className={styles.statVal}>
            {elementOrder === 2 ? text.quadratic : text.linear}
          </span>
        </div>

        <button
          className={styles.solveBtn}
          disabled={!allOk || solverNote !== null || gate.blocked}
          title={gate.reason}
          onClick={solve}
        >
          {gate.running ? text.solving : text.runStaticSolve}
        </button>

        <ProgressCard channel="solve" logs={logs} />
        {footer}
      </div>
    </div>
  );
}
