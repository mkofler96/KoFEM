// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A result plot's section cut (KOF-390), the panel of its row under the plot:
// cut the model along x, y or z to see the field inside it. A slider places the
// plane across the model, Flip keeps the other side, and the min and max on the
// cut can be shown. The legend keeps referring to the whole model.

import { useMemo } from "react";
import { useModelStore } from "../../store/modelStore";
import { useDeformFactor } from "../../hooks/useDeformFactor";
import { deformedPoints, sectionLevel } from "../../lib/sectionCut";
import type { ResultSection, ResultType } from "../../store/modelStore";
import { resultFieldSymbol, resultUnit } from "../../lib/resultField";
import { useIntlTag, useT } from "../../i18n/useLocale";
import { formatExponential, formatSignificant } from "../../i18n/numbers";
import { resultsMessages } from "../../i18n/messages/results";
import styles from "./Panel.module.css";

const AXES = ["x", "y", "z"] as const;

export function SectionControls({
  plotId,
  section,
  field,
}: {
  plotId: number;
  section: ResultSection;
  field: ResultType;
}) {
  const setPlotSection = useModelStore((s) => s.setPlotSection);
  const showRange = useModelStore((s) => s.showSectionRange);
  const setShowRange = useModelStore((s) => s.setShowSectionRange);
  const range = useModelStore((s) => s.sectionRange);
  const error = useModelStore((s) => s.sectionError);
  const symbol = resultFieldSymbol(field);
  const unit = resultUnit(field);
  const text = useT(resultsMessages);
  const intl = useIntlTag();

  // Where the plane lies, in mm along its axis on the drawn model, as the
  // viewport places it (useResultSection).
  const nodes = useModelStore((s) => s.nodes);
  const result = useModelStore((s) => s.result);
  const factor = useDeformFactor().factor;
  const placed = useMemo((): { level: number } | { error: string } | null => {
    if (result === null) return null;
    try {
      const points = deformedPoints(nodes, result.displacements, factor);
      return { level: sectionLevel(points, section.axis, section.position) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }, [nodes, result, factor, section.axis, section.position]);
  const level = placed !== null && "level" in placed ? placed.level : null;
  const levelError = placed !== null && "error" in placed ? placed.error : null;
  // The viewport's reason the cut cannot be drawn, else why it cannot be placed.
  const cannotDraw = error ?? levelError;
  const update = (change: Partial<ResultSection>) =>
    setPlotSection(plotId, { ...section, ...change });

  return (
    <>
      <div className={styles.formRow}>
        <span className={styles.formLabel}>{text.along}</span>
        <select
          className={styles.formSelect}
          data-testid="section-axis"
          aria-label={text.sectionAxis}
          value={AXES[section.axis]}
          onChange={(e) =>
            update({
              axis: AXES.indexOf(
                e.target.value as (typeof AXES)[number],
              ) as ResultSection["axis"],
            })
          }
        >
          {AXES.map((name) => (
            <option key={name} value={name}>
              {name.toUpperCase()}
            </option>
          ))}
        </select>
      </div>
      <div className={styles.sliderRow}>
        <input
          type="range"
          min={0}
          max={1}
          step={0.005}
          value={section.position}
          onChange={(e) => update({ position: Number(e.target.value) })}
          style={{ flex: 1, minWidth: 0 }}
          aria-label={text.sectionPosition}
          aria-valuetext={
            level === null
              ? undefined
              : `${AXES[section.axis]} = ${formatSignificant(level, 4, intl)} mm`
          }
        />
        {level !== null && (
          <output className={styles.statVal} data-testid="section-level">
            {AXES[section.axis]} = {formatSignificant(level, 4, intl)} mm
          </output>
        )}
        <button
          className={styles.outlineBtn}
          data-testid="section-flip"
          aria-pressed={section.flipped}
          onClick={() => update({ flipped: !section.flipped })}
          style={{ width: "auto", marginTop: 0 }}
        >
          {text.flip}
        </button>
      </div>
      {cannotDraw !== null && (
        <div className={styles.fieldError} data-testid="section-error">
          {text.sectionCannotDraw(cannotDraw)}
        </div>
      )}
      <label className={styles.statRow} style={{ justifyContent: "start" }}>
        <input
          type="checkbox"
          data-testid="section-range"
          checked={showRange}
          onChange={(e) => setShowRange(e.target.checked)}
        />
        <span className={styles.statKey} style={{ marginLeft: 6 }}>
          {text.showRangeOnCut}
        </span>
      </label>
      {showRange &&
        (range ? (
          (["min", "max"] as const).map((end) => (
            <div className={styles.statRow} key={end}>
              <span className={styles.statKey}>
                {end === "min" ? text.minOnCut(symbol) : text.maxOnCut(symbol)}
              </span>
              <span
                className={styles.statVal}
                data-testid={`section-${end}`}
                data-value={range[end]}
              >
                {formatExponential(range[end], 3, intl)} {unit}
              </span>
            </div>
          ))
        ) : (
          <div className={styles.formNote}>{text.planeMissesModel}</div>
        ))}
      <button
        className={styles.dangerLink}
        data-testid="delete-section"
        onClick={() => setPlotSection(plotId, null)}
      >
        {text.deleteSectionCut}
      </button>
    </>
  );
}
