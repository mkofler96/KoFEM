// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useId, useState, type ReactNode } from "react";
import { useModelStore } from "../../store/modelStore";
import type { ResultType } from "../../store/modelStore";
import { plotLabel } from "../../store/studySlice";
import {
  groupResultFields,
  resultFieldTex,
  resultTypesOf,
  type ResultGroup,
} from "../../lib/resultField";
import { useT } from "../../i18n/useLocale";
import {
  resultFieldMessages,
  resultsMessages,
} from "../../i18n/messages/results";
import { MathSymbol } from "./MathSymbol";
import styles from "./Panel.module.css";

// "Von Mises stress" → "von-mises-stress", "Normal stress σxx" →
// "normal-stress-sigmaxx", for test ids.
function fieldSlug(field: ResultType): string {
  return field
    .toLowerCase()
    .replace(/σ/g, "sigma")
    .replace(/τ/g, "tau")
    .replace(/[^a-z]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function useGroupNames(): Record<ResultGroup, string> {
  const text = useT(resultsMessages);
  return {
    displacement: text.groupDisplacement,
    stress: text.groupStress,
    strain: text.groupStrain,
    contact: text.groupContact,
  };
}

// A field's name under its kind's heading: "Magnitude" and "In x" under
// "Displacement", "Normal x" and "Shear xy" under "Stress".
function useRowLabels(): Record<ResultType, string> {
  const text = useT(resultsMessages);
  return {
    "Displacement (magnitude)": text.rowMagnitude,
    Ux: text.rowAlongAxis("x"),
    Uy: text.rowAlongAxis("y"),
    Uz: text.rowAlongAxis("z"),
    "Von Mises stress": text.rowVonMises,
    "Normal stress σxx": text.rowNormal("x"),
    "Normal stress σyy": text.rowNormal("y"),
    "Normal stress σzz": text.rowNormal("z"),
    "Shear stress τxy": text.rowShear("xy"),
    "Shear stress τyz": text.rowShear("yz"),
    "Shear stress τzx": text.rowShear("zx"),
    "Max principal stress σ1": text.rowMaxPrincipal,
    "Min principal stress σ3": text.rowMinPrincipal,
    "Contact pressure": text.rowPressure,
    "Contact status": text.rowStatus,
    "Out-of-plane stress σzz": text.rowOutOfPlane,
    "Out-of-plane strain εzz": text.rowOutOfPlane,
  };
}

// A kind's heading over the card that lists its rows.
function AddGroup({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} data-testid={testId}>
      <div id={id} className={styles.addGroupLabel}>
        {label}
      </div>
      <div className={styles.addList}>{children}</div>
    </div>
  );
}

// One row of a card: what a click adds, and at its end the symbol of the
// field or whatever else `end` holds.
function AddRow({
  testId,
  label,
  end,
  hint,
  disabled,
  nested,
  expanded,
  onClick,
}: {
  testId: string;
  label: string;
  end: ReactNode;
  // Shown on hover: what the row adds, or why it cannot be added.
  hint: string | undefined;
  disabled: boolean;
  nested: boolean;
  // Set on the row that folds others out; undefined on a row that adds.
  expanded: boolean | undefined;
  onClick: () => void;
}) {
  return (
    <button
      className={`${styles.addRow} ${nested ? styles.addRowNested : ""}`}
      data-testid={testId}
      title={hint}
      disabled={disabled}
      aria-expanded={expanded}
      onClick={onClick}
    >
      <span>{label}</span>
      {end}
    </button>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width="12"
      height="12"
      aria-hidden="true"
      className={`${styles.addRowChevron} ${open ? styles.addRowChevronOpen : ""}`}
    >
      <path
        d="M2.5 4.5l3.5 3.5 3.5-3.5"
        stroke="currentColor"
        strokeWidth="1.3"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Results → + Add: pick the result to plot — a field of the static solve by
// kind, the support reactions, a cut, or what another study produced. A
// result its study has not produced yet cannot be picked (KOF-633).
export function AddResultPlot() {
  const result = useModelStore((s) => s.result);
  const planeNormal = useModelStore((s) => s.planeMesh?.frame.normal ?? null);
  const hasStatic = result !== null;
  // The contact fields only once a solve found a contact.
  const staticFields = resultTypesOf(result, planeNormal);
  const hasDensity = useModelStore((s) => s.densityResult !== null);
  const hasRefinement = useModelStore(
    (s) => s.refinementStudy?.status === "done",
  );
  const addResultPlot = useModelStore((s) => s.addResultPlot);
  const addPlotSection = useModelStore((s) => s.addPlotSection);
  const showReactions = useModelStore((s) => s.showReactions);
  const addReactions = useModelStore((s) => s.addReactions);
  // A cut is added to the plot on screen, a field of the static solve.
  const shownPlot = useModelStore((s) =>
    s.resultPlots.find((p) => p.id === s.shownPlotId && p.source === "static"),
  );
  const [componentsOpen, setComponentsOpen] = useState(false);
  const text = useT(resultsMessages);
  const fields = useT(resultFieldMessages);
  const groupNames = useGroupNames();
  const rowLabels = useRowLabels();

  const fieldRow = (field: ResultType, nested: boolean) => {
    const symbol = resultFieldTex(field);
    return (
      <AddRow
        key={field}
        testId={`add-plot-${fieldSlug(field)}`}
        label={rowLabels[field]}
        end={symbol !== null && <MathSymbol markup={symbol} />}
        hint={fields[field]}
        disabled={!hasStatic}
        nested={nested}
        expanded={undefined}
        onClick={() => addResultPlot("static", field)}
      />
    );
  };

  return (
    <div className={styles.addGroups}>
      {!hasStatic && (
        <span className={styles.addChoiceHint} data-testid="add-static-first">
          {text.runStaticFirst}
        </span>
      )}
      {groupResultFields(staticFields).map(
        ({ group, fields: leading, components }) => (
          <AddGroup
            key={group}
            label={groupNames[group]}
            testId={`add-group-${group}`}
          >
            {leading.map((field) => fieldRow(field, false))}
            {components.length > 0 && (
              <AddRow
                testId={`add-${group}-components`}
                label={text.rowComponents}
                end={<Chevron open={componentsOpen} />}
                hint={undefined}
                disabled={false}
                nested={false}
                expanded={componentsOpen}
                onClick={() => setComponentsOpen(!componentsOpen)}
              />
            )}
            {componentsOpen && components.map((field) => fieldRow(field, true))}
          </AddGroup>
        ),
      )}
      <AddGroup label={text.groupOther} testId="add-group-other">
        <AddRow
          testId="add-reactions"
          label={text.reactions}
          end={null}
          hint={
            !hasStatic
              ? undefined
              : showReactions
                ? text.alreadyListed
                : text.reactionsHint
          }
          disabled={!hasStatic || showReactions}
          nested={false}
          expanded={undefined}
          onClick={addReactions}
        />
        <AddRow
          testId="add-plot-section"
          label={text.sectionCut}
          end={null}
          hint={
            !shownPlot
              ? text.showStaticFieldFirst
              : shownPlot.section !== null
                ? text.alreadyHasCut(plotLabel(shownPlot))
                : text.cutThrough(plotLabel(shownPlot))
          }
          disabled={!shownPlot || shownPlot.section !== null}
          nested={false}
          expanded={undefined}
          onClick={() => shownPlot && addPlotSection(shownPlot.id)}
        />
        {hasDensity && (
          <AddRow
            testId="add-plot-density"
            label={text.density}
            end={null}
            hint={text.densityHint}
            disabled={false}
            nested={false}
            expanded={undefined}
            onClick={() => addResultPlot("density", null)}
          />
        )}
        {hasRefinement && (
          <AddRow
            testId="add-plot-refinement"
            label={text.meshRefinement}
            end={null}
            hint={text.refinementHint}
            disabled={false}
            nested={false}
            expanded={undefined}
            onClick={() => addResultPlot("refinement", null)}
          />
        )}
      </AddGroup>
    </div>
  );
}
