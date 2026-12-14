// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";
import {
  REFINEMENT_RATIOS,
  ratioLabel,
  sizeLabel,
  studyFingerprint,
  verdictLine,
  type RefinementFieldErrors,
  type RefinementSettingsInput,
} from "../../lib/refinementStudy";
import {
  studyName,
  type RefinementStudyRun,
  type Study,
} from "../../store/studySlice";
import { useModelStore } from "../../store/modelStore";
import { resultTypesOf } from "../../lib/resultField";
import type { ResultType } from "../../store/resultsSlice";
import { useRunGate } from "../../hooks/useRunGate";
import { useSolver } from "../../hooks/useSolver";
import {
  cancelRefinementStudy,
  useRefinementStudy,
} from "../../hooks/useRefinementStudy";
import { LogSection } from "./LogSection";
import { tr, useIntlTag, useT } from "../../i18n/useLocale";
import { formatFixed, formatPrecision } from "../../i18n/numbers";
import { studiesMessages } from "../../i18n/messages/studies";
import { resultFieldMessages } from "../../i18n/messages/results";
import { useShownText } from "../../hooks/useShownText";
import styles from "./Panel.module.css";
import own from "./RefinementStudy.module.css";

// The fields of a level: its solves find no contact.
const STUDY_FIELDS = resultTypesOf(null);

// Mesh refinement study (KOF-401): the study's panel under Studies, which runs
// it, and its result under Results — the verdict, the convergence chart (drawn
// in the centre, RefinementChart) and the levels, each of which opens in 3D.

// "25, 17.7 and 12.5"
function listSizes(sizes: number[]): string {
  const labels = sizes.map(sizeLabel);
  return labels.length < 2
    ? labels.join("")
    : tr(studiesMessages).listTwo(
        labels.slice(0, -1).join(", "),
        labels[labels.length - 1],
      );
}

function percent(fraction: number, intl: string): string {
  const pct = fraction * 100;
  return `${pct > 0 ? "+" : pct < 0 ? "−" : "±"}${formatFixed(Math.abs(pct), 1, intl)} %`;
}

// One typed setting with its inline validation message. The value is the raw
// text (parsed in useRefinementStudy), so an invalid field shows its error and
// blocks the run instead of falling back to a default.
function SettingField({
  field,
  label,
  errors,
}: {
  field: Exclude<keyof RefinementSettingsInput, "ratio">;
  label: string;
  errors: RefinementFieldErrors;
}) {
  const value = useModelStore((s) => s.refinementInput[field]);
  const setSetting = useModelStore((s) => s.setRefinementSetting);
  const typed = useShownText(value, (text) => setSetting(field, text));
  const err = errors[field];
  return (
    <>
      <div className={styles.formRow}>
        <label className={styles.formLabel}>{label}</label>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={typed.value}
          aria-label={label}
          aria-invalid={err !== undefined}
          data-testid={`refinement-${field}`}
          onChange={(e) => typed.onChange(e.target.value)}
          onBlur={typed.onBlur}
        />
      </div>
      {err && <div className={styles.fieldError}>{err}</div>}
    </>
  );
}

// The study under Studies: its settings and the one button. The static case's
// own checks are not repeated: a static study that solves is ready to refine,
// and one that does not says why on its own panel. Run hands off to Results,
// where the study's progress shows.
export function RefinementStudyPanel({
  staticCase,
  header,
  footer,
}: {
  staticCase: Study | null;
  header: ReactNode;
  footer: ReactNode;
}) {
  const { allOk, checks, elementOrder, logs } = useSolver();
  const { run, refusal, settingsErrors, plannedSizes, start } =
    useRefinementStudy();
  const ratio = useModelStore((s) => s.refinementInput.ratio);
  const setSetting = useModelStore((s) => s.setRefinementSetting);
  const gate = useRunGate("study");
  const text = useT(studiesMessages);
  const running = run?.status === "running";
  const notReady = checks.find(([ok]) => !ok);
  const blocked =
    staticCase === null
      ? text.pickStaticToRefine
      : !allOk && notReady !== undefined
        ? text.notReady(studyName(text, staticCase), notReady[1])
        : refusal;
  const settingsOk = Object.keys(settingsErrors).length === 0;

  return (
    <div className={styles.panel}>
      <div className={styles.tabContent}>
        {header}

        <div className={styles.sectionLabel} style={{ marginTop: 16 }}>
          {text.studySettings}
        </div>
        <SettingField
          field="levels"
          label={text.levels}
          errors={settingsErrors}
        />
        <div className={styles.formRow}>
          <label className={styles.formLabel} htmlFor="refinement-ratio">
            {text.refineBy}
          </label>
          <select
            id="refinement-ratio"
            className={styles.formSelect}
            data-testid="refinement-ratio"
            value={ratio}
            onChange={(e) => setSetting("ratio", e.target.value)}
          >
            {REFINEMENT_RATIOS.map((r) => (
              <option key={r} value={String(r)}>
                {ratioLabel(r)}
              </option>
            ))}
          </select>
        </div>
        {settingsErrors.ratio && (
          <div className={styles.fieldError}>{settingsErrors.ratio}</div>
        )}
        <SettingField
          field="tolerance"
          label={text.targetError}
          errors={settingsErrors}
        />
        <div className={styles.statRow}>
          <span className={styles.statKey}>{text.elementOrder}</span>
          <span className={styles.statVal}>
            {elementOrder === 2 ? text.quadratic : text.linear}
          </span>
        </div>

        <button
          className={styles.solveBtn}
          data-testid="refinement-study-run"
          disabled={!allOk || gate.blocked || blocked !== null || !settingsOk}
          title={gate.reason}
          onClick={start}
        >
          {running ? text.runningStudy : text.runStudy}
        </button>
        {running && <CancelStudy />}
        {blocked !== null ? (
          <div className={own.note} data-testid="refinement-study-refusal">
            {blocked}
          </div>
        ) : (
          plannedSizes !== null &&
          !running && (
            <div className={own.hint} data-testid="refinement-study-plan">
              {text.plan(listSizes(plannedSizes))}
            </div>
          )
        )}

        <LogSection logs={logs} busy={gate.running} />
        {footer}
      </div>
    </div>
  );
}

// Ends the running study with the levels it has solved.
function CancelStudy() {
  const text = useT(studiesMessages);
  return (
    <button
      className={styles.cancelBtn}
      style={{ width: "100%", marginTop: 8 }}
      data-testid="refinement-study-cancel"
      onClick={cancelRefinementStudy}
    >
      {text.cancel}
    </button>
  );
}

// One planned level: solved (a button that opens it), being worked on, or
// still to come.
function LevelRow({
  index,
  run,
  shown,
  current,
  locked,
  onOpen,
}: {
  index: number;
  run: RefinementStudyRun;
  shown: boolean;
  current: boolean;
  locked: boolean;
  onOpen: () => void;
}) {
  const text = useT(studiesMessages);
  const intl = useIntlTag();
  const size = `${sizeLabel(run.plannedSizes[index])} mm`;
  const level = run.levels[index];
  if (level === undefined) {
    const working = run.status === "running" && index === run.levels.length;
    const status = working
      ? run.phase === "meshing"
        ? text.meshing
        : text.solving
      : run.status === "running"
        ? text.waiting
        : "—";
    return (
      <div className={`${own.row} ${own.rowPending}`}>
        <span className={own.rowMain}>{size}</span>
        <span className={own.rowValue}>{status}</span>
      </div>
    );
  }
  const previous = run.levels[index - 1];
  const change =
    previous === undefined
      ? null
      : (level.maxDisplacement - previous.maxDisplacement) /
        previous.maxDisplacement;
  return (
    <button
      className={`${own.row} ${shown ? own.rowShown : ""}`}
      data-testid="refinement-study-level"
      data-size={level.sizes.max}
      data-elements={level.elements}
      data-nodes={level.nodes}
      data-max-displacement={level.maxDisplacement}
      data-mean-edge={level.meanEdgeLength}
      aria-current={shown}
      disabled={locked}
      title={locked ? undefined : text.openLevel}
      onClick={onOpen}
    >
      <span className={own.rowMain}>
        {size}
        <span className={own.rowSub}>
          {text.elements(level.elements.toLocaleString(intl))} ·{" "}
          {text.meanEdge(sizeLabel(level.meanEdgeLength))}
          {current && !shown && text.currentMesh}
        </span>
      </span>
      <span className={own.rowValue}>
        {formatPrecision(level.maxDisplacement, 4, intl)} mm
        {change !== null && (
          <span className={own.rowSub}>{percent(change, intl)}</span>
        )}
      </span>
    </button>
  );
}

// The study's result under Results: the verdict, then the chart and the levels
// to choose from. The chart or the opened level fills the centre.
export function RefinementResult({ run }: { run: RefinementStudyRun }) {
  const shown = useModelStore((s) => s.refinementLevelShown);
  const showLevel = useModelStore((s) => s.showRefinementLevel);
  const nodes = useModelStore((s) => s.nodes);
  const resultType = useModelStore((s) => s.resultType);
  const setResultType = useModelStore((s) => s.setResultType);
  const text = useT(studiesMessages);
  const fields = useT(resultFieldMessages);
  // The levels are of the model the study solved; an edit since makes them
  // another model's.
  const stale = useModelStore(
    (s) => run.status !== "running" && studyFingerprint(s) !== run.fingerprint,
  );
  const assessment = run.status === "done" ? run.assessment : null;
  const line =
    assessment === null
      ? null
      : verdictLine(assessment, run.settings.tolerance);

  return (
    <div className={own.result}>
      {run.error && (
        <div
          className={styles.errorBanner}
          data-testid="refinement-study-error"
        >
          <span>{run.error}</span>
        </div>
      )}
      {line && (
        <div
          className={line.converged ? own.converged : own.notConverged}
          data-testid="refinement-study-verdict"
          data-method={assessment?.method}
        >
          {line.text}
        </div>
      )}
      {assessment?.stressRising && (
        <div className={own.note} data-testid="refinement-study-stress-note">
          {text.stressRising}
        </div>
      )}
      {run.stopNote && (
        <div className={own.note} data-testid="refinement-study-stop-note">
          {run.stopNote}
        </div>
      )}

      <div className={own.list}>
        <button
          className={`${own.row} ${shown === null ? own.rowShown : ""}`}
          data-testid="refinement-chart-row"
          aria-current={shown === null}
          onClick={() => showLevel(null)}
        >
          <span className={own.rowMain}>{text.convergenceChart}</span>
        </button>
        {run.plannedSizes.map((size, i) => (
          <LevelRow
            key={size}
            index={i}
            run={run}
            shown={shown === i}
            current={run.snapshots[i]?.nodes === nodes}
            locked={run.status === "running" || stale}
            onOpen={() => showLevel(i)}
          />
        ))}
      </div>

      {run.status === "running" && <CancelStudy />}

      {stale ? (
        <div className={own.note} data-testid="refinement-study-stale">
          {text.stale}
        </div>
      ) : (
        run.status === "done" && (
          <div className={own.hint}>{text.openingLevel}</div>
        )
      )}

      {shown !== null && (
        <select
          className={styles.formSelect}
          style={{ marginTop: 12 }}
          data-testid="refinement-level-field"
          value={resultType}
          onChange={(e) => setResultType(e.target.value as ResultType)}
        >
          {STUDY_FIELDS.map((t) => (
            <option key={t} value={t}>
              {fields[t]}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
