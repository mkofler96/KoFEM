// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState, type ReactNode } from "react";
import { useModelStore } from "../../store/modelStore";
import { autoLengthOf } from "../../store/topOptSlice";
import type { Study, TopOptNumericField } from "../../store/modelStore";
import { useTopOpt, type FieldErrors } from "../../hooks/useTopOpt";
import { resultUnit } from "../../lib/resultField";
import {
  LoadCaseWeights,
  weightsValid,
  type WeightDrafts,
} from "./LoadCaseWeights";
import { LogSection } from "./LogSection";
import { useRunGate } from "../../hooks/useRunGate";
import { NotConvergedNotice } from "./NotConvergedNotice";
import { PreflightChecks } from "./PreflightChecks";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { formatSignificant } from "../../i18n/numbers";
import { planeBodies } from "../../lib/planeModel";
import { COMPLIANCE_UNIT } from "../../lib/topOptSettings";
import { optimizeMessages } from "../../i18n/messages/optimize";
import { studiesMessages } from "../../i18n/messages/studies";
import { studyName } from "../../store/studySlice";
import { FailureBanner } from "./FailureBanner";
import { HintIcon } from "./HintIcon";
import { derivedStudyChecks } from "../../lib/preflight";
import { useShownText } from "../../hooks/useShownText";
import styles from "./Panel.module.css";

// One labelled numeric setting bound to the store, with its inline validation
// message. The value is the raw text the user typed (parsed and range-checked in
// useTopOpt), so an in-progress edit is never coerced — an invalid field shows
// its error and blocks the run rather than falling back to a default.
function SettingField({
  field,
  label,
  hint,
  errors,
  unit,
  placeholder,
}: {
  field: TopOptNumericField;
  label: string;
  hint?: string;
  errors: FieldErrors;
  unit?: string;
  placeholder?: string;
}) {
  const value = useModelStore((s) => s.topOpt[field]);
  const setTopOptSetting = useModelStore((s) => s.setTopOptSetting);
  // An empty field is not wrong, only unfinished: the pre-flight row asks for
  // it, and the field shows no error before anything was typed (KOF-629).
  const err = value.trim() === "" ? undefined : errors[field];
  const text = useShownText(value, (typed) => setTopOptSetting(field, typed));
  return (
    <>
      <div className={styles.formRow}>
        <label className={styles.formLabel}>
          {label}
          {hint && <HintIcon symbol="ⓘ" hint={hint} tone="hint" />}
        </label>
        <input
          className={styles.formInput}
          type="text"
          inputMode="decimal"
          value={text.value}
          placeholder={placeholder}
          aria-label={label}
          aria-invalid={err !== undefined}
          onChange={(e) => text.onChange(e.target.value)}
          onBlur={text.onBlur}
        />
        {unit && <span className={styles.unitSuffix}>{unit}</span>}
      </div>
      {err && <div className={styles.fieldError}>{err}</div>}
    </>
  );
}

// One optimization study: optimizes the material layout for the supports and
// loads of its static case. `header` / `footer` carry the study's own controls
// (its static case, delete).
export function OptimizePanel({
  staticCase,
  header,
  footer,
}: {
  staticCase: Study | null;
  header: ReactNode;
  footer: ReactNode;
}) {
  const method = useModelStore((s) => s.topOpt.method);
  const objective = useModelStore((s) => s.topOpt.objective);
  const setTopOptMethod = useModelStore((s) => s.setTopOptMethod);
  const setTopOptObjective = useModelStore((s) => s.setTopOptObjective);
  const stressConstraint = useModelStore((s) => s.topOpt.stressConstraint);
  const setStressConstraint = useModelStore((s) => s.setStressConstraint);
  const keepLoadsAndSupportsSolid = useModelStore(
    (s) => s.topOpt.keepLoadsAndSupportsSolid,
  );
  const setKeepLoadsAndSupportsSolid = useModelStore(
    (s) => s.setKeepLoadsAndSupportsSolid,
  );
  const projection = useModelStore((s) => s.topOpt.projection);
  const setTopOptProjection = useModelStore((s) => s.setTopOptProjection);
  const stressAggregation = useModelStore((s) => s.topOpt.stressAggregation);
  const setStressAggregation = useModelStore((s) => s.setStressAggregation);
  const levelSet = method === "level_set";
  // A 2D model is optimized with SIMP only (KOF-611): it is not offered the
  // level set, unless a saved setup chose it and needs a way back.
  const is2D = useModelStore((s) => planeBodies(s.properties).length > 0);
  // The max-stress constraint is SIMP-only (KOF-236): its controls are hidden in
  // level-set mode, and useTopOpt neither validates nor sends it there.
  const stressOn = !levelSet && stressConstraint;
  const gate = useRunGate("optimize");
  const text = useT(optimizeMessages);
  const studyText = useT(studiesMessages);
  const {
    optimize,
    cancel,
    error,
    setError,
    isOptimizing,
    measuringFullPart,
    cancelFullPart,
    allOk: modelOk,
    caseChecks,
    checks: ownChecks,
    errors,
    logs,
  } = useTopOpt();
  // Without a static case there is nothing to optimize for.
  const checks = derivedStudyChecks(
    {
      ok: staticCase !== null,
      label: staticCase
        ? text.staticCase(studyName(studyText, staticCase))
        : text.noStaticCase,
    },
    caseChecks,
    ownChecks,
  );
  // The weight fields are shown for minimum compliance only.
  const intl = useIntlTag();
  const loadCases = useModelStore((s) => s.loadCases);
  const [weightDrafts, setWeightDrafts] = useState<WeightDrafts>({});
  const weightsOk =
    objective !== "min_compliance" ||
    weightsValid(loadCases, weightDrafts, intl);
  const allOk = modelOk && staticCase !== null && weightsOk;
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // A run that stopped at its iteration limit (KOF-412) offers to run again
  // with a higher one; useTopOpt starts the requested run. The live density
  // and the convergence chart are on Results → Density, where a run goes as
  // it starts.
  const densityResult = useModelStore((s) => s.densityResult);
  const rerunTopOpt = useModelStore((s) => s.rerunTopOpt);
  // An empty radius is sized from the mesh: once a run has done so with this
  // method, the field shows that length (KOF-629).
  const usedLength = useModelStore((s) =>
    autoLengthOf(s.densityResult ?? s.parkedDesign, s.topOpt.method),
  );
  const autoLength =
    usedLength === undefined
      ? text.autoLength
      : `${text.autoLength} · ${formatSignificant(usedLength, 3, intl)}`;

  return (
    <div className={styles.panel} data-testid="optimize-panel">
      <div className={styles.tabContent}>
        {header}
        {error && (
          <FailureBanner
            notice={error}
            onClose={() => setError(null)}
            testId="optimize-error"
          />
        )}

        <PreflightChecks checks={checks} />

        {(!is2D || levelSet) && (
          <>
            <div className={styles.sectionLabel} style={{ marginTop: 16 }}>
              {text.method}
            </div>
            <div className={styles.segToggle}>
              <button
                className={`${styles.segBtn} ${!levelSet ? styles.segBtnActive : ""}`}
                title={text.simpNote}
                onClick={() => setTopOptMethod("simp")}
              >
                SIMP
              </button>
              <button
                className={`${styles.segBtn} ${levelSet ? styles.segBtnActive : ""}`}
                title={text.levelSetNote}
                onClick={() => setTopOptMethod("level_set")}
              >
                {text.levelSet}
              </button>
            </div>
          </>
        )}

        <div className={styles.sectionLabel} style={{ marginTop: 16 }}>
          {text.objective}
        </div>
        <div className={styles.segToggle}>
          <button
            className={`${styles.segBtn} ${objective === "min_compliance" ? styles.segBtnActive : ""}`}
            onClick={() => setTopOptObjective("min_compliance")}
          >
            {text.minCompliance}
          </button>
          <button
            className={`${styles.segBtn} ${objective === "min_volume" ? styles.segBtnActive : ""}`}
            onClick={() => setTopOptObjective("min_volume")}
          >
            {text.minVolume}
          </button>
        </div>

        <div className={styles.sectionLabel}>{text.constraint}</div>
        {objective === "min_compliance" ? (
          <SettingField
            field="volumeFraction"
            label={text.volumeFraction}
            hint={text.volumeFractionHint}
            errors={errors}
          />
        ) : (
          <SettingField
            field="complianceLimit"
            label={text.complianceLimit}
            hint={stressOn ? text.complianceStressHint : text.complianceHint}
            errors={errors}
            unit={COMPLIANCE_UNIT}
            placeholder={measuringFullPart ? "…" : undefined}
          />
        )}

        {objective === "min_compliance" && (
          <LoadCaseWeights
            drafts={weightDrafts}
            onDraft={(id, typed) =>
              setWeightDrafts((drafts) => ({ ...drafts, [id]: typed }))
            }
          />
        )}

        {!levelSet && (
          <label className={styles.formRow}>
            <input
              type="checkbox"
              data-testid="topopt-stress-constraint"
              checked={stressConstraint}
              onChange={(e) => setStressConstraint(e.target.checked)}
            />
            <span className={styles.bodyLabel}>{text.maxStressConstraint}</span>
          </label>
        )}
        {stressOn && (
          <SettingField
            field="maxStress"
            label="σ_vm ≤"
            hint={text.maxStressHint(resultUnit("Von Mises stress"))}
            errors={errors}
          />
        )}

        {levelSet ? (
          <>
            <div className={styles.sectionLabel}>{text.levelSetParameters}</div>
            <SettingField
              field="filterRadius"
              label={text.lengthScale}
              hint={text.lengthScaleHint}
              errors={errors}
              unit="mm"
              placeholder={autoLength}
            />
          </>
        ) : (
          <>
            <div className={styles.sectionLabel}>{text.simpParameters}</div>
            <SettingField
              field="penalty"
              label={text.penalty}
              hint={text.penaltyHint}
              errors={errors}
            />
            <SettingField
              field="filterRadius"
              label={text.filterRadius}
              hint={text.filterRadiusHint}
              errors={errors}
              unit="mm"
              placeholder={autoLength}
            />
            <div className={styles.checkboxHintRow}>
              <label className={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  data-testid="topopt-projection"
                  checked={projection}
                  onChange={(e) => setTopOptProjection(e.target.checked)}
                />
                <span className={styles.bodyLabel}>{text.projection}</span>
              </label>
              <HintIcon symbol="ⓘ" hint={text.projectionHint} tone="hint" />
            </div>
          </>
        )}

        <div className={styles.checkboxHintRow}>
          <label className={styles.checkboxLabel}>
            <input
              type="checkbox"
              data-testid="topopt-keep-loads-and-supports"
              checked={keepLoadsAndSupportsSolid}
              onChange={(e) => setKeepLoadsAndSupportsSolid(e.target.checked)}
            />
            <span className={styles.bodyLabel}>
              {text.keepLoadsAndSupportsSolid}
            </span>
          </label>
          <HintIcon
            symbol="ⓘ"
            hint={text.keepLoadsAndSupportsSolidHint}
            tone="hint"
          />
        </div>

        <button
          className={styles.advancedToggle}
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
        >
          <span
            className={`${styles.advancedChevron} ${advancedOpen ? styles.advancedChevronOpen : ""}`}
          >
            ▶
          </span>
          {text.advanced}
        </button>
        {advancedOpen && (
          <>
            {!levelSet && (
              <SettingField
                field="moveLimit"
                label={text.moveLimit}
                hint={text.moveLimitHint}
                errors={errors}
              />
            )}
            <SettingField
              field="maxIterations"
              label={text.maxIterations}
              hint={text.maxIterationsHint}
              errors={errors}
            />
            <SettingField
              field="tolerance"
              label={text.tolerance}
              hint={text.toleranceHint}
              errors={errors}
            />
            {stressOn && (
              <>
                <div className={styles.formRow}>
                  <label className={styles.formLabel}>{text.aggregation}</label>
                  <div className={styles.segToggle}>
                    <button
                      className={`${styles.segBtn} ${stressAggregation === "pnorm" ? styles.segBtnActive : ""}`}
                      onClick={() => setStressAggregation("pnorm")}
                    >
                      P-norm
                    </button>
                    <button
                      className={`${styles.segBtn} ${stressAggregation === "ks" ? styles.segBtnActive : ""}`}
                      onClick={() => setStressAggregation("ks")}
                    >
                      KS
                    </button>
                  </div>
                </div>
                <SettingField
                  field="stressP"
                  label={text.aggregationP}
                  hint={
                    stressAggregation === "pnorm" ? text.pNormHint : text.ksHint
                  }
                  errors={errors}
                />
              </>
            )}
          </>
        )}

        {densityResult && !isOptimizing && (
          <NotConvergedNotice run={densityResult} onRerun={rerunTopOpt} />
        )}

        <button
          className={styles.solveBtn}
          disabled={!allOk || gate.blocked}
          title={gate.reason}
          onClick={optimize}
        >
          {isOptimizing ? text.optimizing : text.runOptimization}
        </button>
        {(isOptimizing || measuringFullPart) && (
          <button
            className={styles.cancelBtn}
            style={{ width: "100%", marginTop: 8 }}
            onClick={isOptimizing ? cancel : cancelFullPart}
          >
            {text.cancel}
          </button>
        )}

        <LogSection channel="optimize" logs={logs} busy={isOptimizing} />
        {footer}
      </div>
    </div>
  );
}
