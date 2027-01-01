// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { ReactNode } from "react";
import { useModelStore } from "../../store/modelStore";
import { selectRunning } from "../../store/runSlice";
import type { DensityResult, TopOptView } from "../../store/modelStore";
import { useTopOpt } from "../../hooks/useTopOpt";
import { resultUnit } from "../../lib/resultField";
import {
  buildDensityStl,
  buildSmoothDensityStl,
  densityStlFileName,
  facetedStlHeader,
  levelSetField,
  nodalDensity,
  smoothStlHeader,
} from "../../lib/densityField";
import { planeDesignStl } from "../../lib/planeDesignStl";
import type { CadFaceProperties } from "../../lib/cadFaceProperties";
import { planeMeshTarget } from "../../lib/planeModel";
import type { PlaneFrame } from "../../lib/planeBasis";
import type { Element, Node, Property } from "../../store/modelStore";
import { DensityThresholdControl } from "./DensityThresholdControl";
import { NotConvergedNotice } from "./NotConvergedNotice";
import { useIntlTag, useT } from "../../i18n/useLocale";
import {
  formatExponential,
  formatFixed,
  formatSignificant,
} from "../../i18n/numbers";
import { COMPLIANCE_UNIT } from "../../lib/topOptSettings";
import { optimizeMessages } from "../../i18n/messages/optimize";
import { runMessages } from "../../i18n/messages/run";
import { useRunGate } from "../../hooks/useRunGate";
import { FailureBanner } from "./FailureBanner";
import { HintIcon } from "./HintIcon";
import styles from "./Panel.module.css";
import own from "./RefinementStudy.module.css";

// Results → Density: the topology optimization's result, laid out like the
// mesh refinement study's (KOF-401). A run comes here as it starts. The list
// switches the centre between the density in 3D — live while the run goes —
// and the convergence chart (TopOptChart), drawn in place of the 3D view. A
// run that stopped at its iteration limit says so first (KOF-412).
export function TopOptResult({ footer }: { footer: ReactNode }) {
  // Holds the optimizer's log stream while the run goes, and starts a "Run
  // again" request.
  const {
    cancel,
    error,
    setError,
    loadPathUnchecked,
    checkingLoadPath,
    checkLoadPath,
    cancelLoadPathCheck,
  } = useTopOpt();
  const densityResult = useModelStore((s) => s.densityResult);
  const isOptimizing = useModelStore(selectRunning("optimize"));
  const liveDensity = useModelStore((s) => s.liveDensity);
  const maxIterations = useModelStore((s) => s.topOpt.maxIterations);
  const view = useModelStore((s) => s.topOptView);
  const setView = useModelStore((s) => s.setTopOptView);
  const rerun = useModelStore((s) => s.rerunTopOpt);
  const text = useT(optimizeMessages);
  const live = isOptimizing ? liveDensity : null;
  // The density the threshold filters: the finished run's, or the live one.
  const shown =
    densityResult !== null
      ? densityResult.density
      : live !== null
        ? live.density
        : null;

  const row = (target: TopOptView, label: string, sub: string | null) => (
    <button
      className={`${own.row} ${view === target ? own.rowShown : ""}`}
      data-testid={`topopt-view-${target}`}
      aria-current={view === target}
      onClick={() => setView(target)}
    >
      <span className={own.rowMain}>
        {label}
        {sub !== null && <span className={own.rowSub}>{sub}</span>}
      </span>
    </button>
  );

  return (
    <div className={styles.panel}>
      <div className={styles.tabContent}>
        <div className={own.result}>
          {error && (
            <FailureBanner
              notice={error}
              onClose={() => setError(null)}
              testId="topopt-error"
            />
          )}
          {isOptimizing ? (
            <div className={own.hint} data-testid="topopt-run-status">
              {live === null
                ? text.starting
                : text.iterationOf(live.it, maxIterations)}
            </div>
          ) : densityResult?.outcome === "converged" && loadPathUnchecked ? (
            <UncheckedDesign
              checking={checkingLoadPath}
              onCheck={checkLoadPath}
            />
          ) : densityResult?.outcome === "converged" &&
            !densityResult.loadPathBroken ? (
            <div className={own.converged} data-testid="topopt-converged">
              {text.convergedAfter(densityResult.iterations)}
            </div>
          ) : (
            densityResult && (
              <NotConvergedNotice run={densityResult} onRerun={rerun} />
            )
          )}

          {(densityResult !== null || isOptimizing) && (
            <div className={own.list}>
              {row(
                "density",
                text.densityIn3d,
                isOptimizing ? text.liveRun : null,
              )}
              {row("chart", text.convergenceChart, null)}
            </div>
          )}

          {(isOptimizing || checkingLoadPath) && (
            <button
              className={styles.cancelBtn}
              style={{ width: "100%" }}
              onClick={isOptimizing ? cancel : cancelLoadPathCheck}
            >
              {text.cancel}
            </button>
          )}
        </div>

        {view === "density" && shown !== null && (
          <div style={{ marginTop: 16 }}>
            <DensityThresholdControl density={shown} />
          </div>
        )}
        {densityResult && <TopOptSummary {...densityResult} />}
        {footer}
      </div>
    </div>
  );
}

// A design from a file that does not say whether it still joins its load to
// its supports (KOF-671), in place of "converged": the check going, or the way
// to start it. `onCheck` is null when the file lacks what the check needs.
function UncheckedDesign({
  checking,
  onCheck,
}: {
  checking: boolean;
  onCheck: (() => void) | null;
}) {
  const text = useT(optimizeMessages);
  const running = useT(runMessages);
  const gate = useRunGate("loadPathCheck");
  if (checking)
    return (
      <div
        className={own.hint}
        role="status"
        data-testid="topopt-load-path-checking"
      >
        {running.loadPathCheckRunning}
      </div>
    );
  return (
    <div
      className={styles.warnNotice}
      role="status"
      data-testid="topopt-load-path-unchecked"
    >
      <span>{text.loadPathUnchecked}</span>
      {onCheck !== null && (
        <button
          className={styles.outlineBtn}
          disabled={gate.blocked}
          title={gate.reason}
          onClick={onCheck}
        >
          {text.checkLoadPath}
        </button>
      )}
    </div>
  );
}

// The finished run: its numbers and the shape's export.
function TopOptSummary(design: DensityResult) {
  const { density, levelSet, history, lengthScale } = design;
  // Changing any TO setting clears the density result, so the store's settings
  // are the ones this run used — including its σ_allow (KOF-236).
  const stressConstraint = useModelStore((s) => s.topOpt.stressConstraint);
  const maxStressText = useModelStore((s) => s.topOpt.maxStress);
  const stressLimit = stressConstraint ? Number(maxStressText) : NaN;
  const threshold = useModelStore((s) => s.densityThreshold);
  const smooth = useModelStore((s) => s.densitySmooth);
  // Something to export at this threshold: a level-set run has material where
  // its mapped φ reaches the cutoff; otherwise some element density must.
  const anyKept =
    smooth && levelSet
      ? levelSetField(levelSet).some((v) => v >= threshold)
      : density.some((d) => d >= threshold);
  let min = Infinity;
  let max = -Infinity;
  for (const d of density) {
    if (d < min) min = d;
    if (d > max) max = d;
  }
  const last = history[history.length - 1];
  const text = useT(optimizeMessages);
  const intl = useIntlTag();

  return (
    <>
      <div className={styles.sectionLabel} style={{ marginTop: 16 }}>
        {text.runSummary}
      </div>
      <div className={styles.statRow}>
        <span className={styles.statKey}>{text.iterations}</span>
        <span className={styles.statVal}>{history.length}</span>
      </div>
      {last && (
        <>
          <div className={styles.statRow}>
            <span className={styles.statKey}>{text.finalVolumeFraction}</span>
            <span className={styles.statVal}>
              {formatFixed(last.volume, 3, intl)}
            </span>
          </div>
          <div className={styles.statRow}>
            <span className={styles.statKey}>{text.finalCompliance}</span>
            {/* data-value: the unrounded number, which the examples' GUI
                test compares with the published one (KOF-322). */}
            <span
              className={styles.statVal}
              data-testid="topopt-final-compliance"
              data-value={last.compliance}
            >
              {formatExponential(last.compliance, 3, intl)} {COMPLIANCE_UNIT}
            </span>
          </div>
          {last.max_stress !== undefined && (
            <div className={styles.statRow}>
              <span className={styles.statKey}>{text.maxVonMises}</span>
              <span
                className={styles.statVal}
                data-testid="topopt-final-max-stress"
              >
                {formatExponential(last.max_stress, 3, intl)}{" "}
                {resultUnit("Von Mises stress")}
                {Number.isFinite(stressLimit)
                  ? text.stressLimit(formatExponential(stressLimit, 3, intl))
                  : ""}
              </span>
            </div>
          )}
          {/* The run accepts a design within its 2 % slack of the limit
              (STRESS_LIMIT_SLACK); the user still sees it is above
              (KOF-629). */}
          {last.max_stress !== undefined &&
            Number.isFinite(stressLimit) &&
            last.max_stress > stressLimit && (
              <div
                className={styles.warnNotice}
                role="status"
                data-testid="topopt-stress-above-limit"
              >
                {text.stressAboveLimit(
                  `${formatSignificant(last.max_stress, 4, intl)} ${resultUnit("Von Mises stress")}`,
                  `${formatSignificant(stressLimit, 4, intl)} ${resultUnit("Von Mises stress")}`,
                )}
              </div>
            )}
        </>
      )}
      {lengthScale !== undefined && (
        <div className={styles.statRow}>
          <span className={styles.statKey}>
            {levelSet ? text.lengthScale : text.filterRadius}
          </span>
          <span className={styles.statVal} data-testid="topopt-length-scale">
            {formatSignificant(lengthScale, 3, intl)} mm
          </span>
        </div>
      )}
      <div className={styles.statRow}>
        <span className={styles.statKey}>{text.densityRange}</span>
        <span className={styles.statVal}>
          {formatFixed(min, 3, intl)} – {formatFixed(max, 3, intl)}
        </span>
      </div>

      <div className={styles.sectionLabel} style={{ marginTop: 16 }}>
        {text.export}
        <HintIcon
          symbol="ⓘ"
          hint={smooth ? text.smoothExport : text.facetedExport}
          tone="hint"
        />
      </div>
      <button
        className={styles.outlineBtn}
        onClick={() => downloadDensityStl(design, threshold, smooth)}
        disabled={!anyKept}
      >
        {text.exportStl}
      </button>
      {!anyKept && (
        <div className={styles.formNote} style={{ marginTop: 6 }}>
          {text.nothingKept}
        </div>
      )}
    </>
  );
}

// Writes the thresholded shape the viewport shows as a binary STL (KOF-239):
// the smooth surface in Smooth mode (the level set's own φ contour, or the
// node-averaged density for SIMP — the same field DensityField draws), the
// element boundary in Elements mode. A 2D model's shape is extruded through
// its thickness to the solid it stands for (KOF-666).
function downloadDensityStl(
  design: DensityResult,
  threshold: number,
  smooth: boolean,
) {
  const { density, levelSet } = design;
  const { nodes, elements, modelName, planeMesh, properties, cadFaces } =
    useModelStore.getState();
  const field = !smooth
    ? null
    : levelSet
      ? levelSetField(levelSet)
      : nodalDensity(nodes, elements, density);
  const what = levelSet ? "level set" : "density";
  const stl =
    planeMesh === null
      ? smooth
        ? field &&
          buildSmoothDensityStl(nodes, elements, field, threshold, what)
        : buildDensityStl(nodes, elements, density, threshold)
      : planeShapeStl(
          { nodes, elements, density, threshold, field, what },
          planeMesh.frame,
          properties,
          cadFaces,
        );
  if (!stl)
    throw new Error(
      `STL export: no surface at threshold ${threshold} — the density (${density.length} values) does not match the current mesh or keeps no element`,
    );
  const url = URL.createObjectURL(new Blob([stl], { type: "model/stl" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = densityStlFileName(modelName, threshold, design);
  anchor.click();
  URL.revokeObjectURL(url);
}

// The 2D design's shape, smooth when `field` is given, each body extruded
// across the thickness the plane solve used; null when nothing is kept.
function planeShapeStl(
  shape: {
    nodes: Node[];
    elements: Element[];
    density: Float64Array;
    threshold: number;
    field: Float64Array | null;
    what: string;
  },
  frame: PlaneFrame,
  properties: Property[],
  cadFaces: CadFaceProperties[] | null,
): ArrayBuffer | null {
  const { what, ...design } = shape;
  const target = planeMeshTarget(properties);
  if (target.kind !== "plane")
    throw new Error(
      `STL export: the 2D design has no thickness to extrude across${target.kind === "refused" ? ` (${target.message})` : ""}`,
    );
  if (cadFaces === null)
    throw new Error(
      "STL export: the geometry has no CAD faces to orient the 2D bodies by",
    );
  return planeDesignStl(
    {
      ...design,
      frame,
      bodies: target.bodies,
      thickness: target.thickness,
      cadFaces,
    },
    design.field
      ? smoothStlHeader(what, design.threshold)
      : facetedStlHeader(design.threshold),
  );
}
