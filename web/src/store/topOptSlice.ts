// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Topology-optimization slice (KOF-232, TO epic KOF-226): the SIMP setup the
// Optimize panel configures, and the run status. Settings are the persisted
// half — they travel in the saved analysis file alongside the solve settings —
// so they live here in the store rather than in the panel's component state.
// A finished run travels in the file too (KOF-632, lib/analysisFile); a
// settings change still clears it, as it no longer matches the setup.

import type {
  TopOptHistoryEntry,
  TopOptSettings,
} from "../lib/solve/contracts.js";
import type { ModelState, SliceCreator } from "./modelStore";
import { settingsChanged } from "./invalidateResults";
import { parseTopOptSettings, sameTopOptSettings } from "../lib/topOptSettings";
import { selectRunning } from "./runSlice";
import {
  rerunIterationLimit,
  type TopOptConvergence,
} from "../lib/topOptConvergence";
import { ensurePlot, showPlot } from "./studySlice";
import { endPickSessionOutside } from "./pickSlice";
import type { FailureNotice } from "../lib/solve/failureAdvice";
import type {
  LoadPathCheck,
  StreamedIteration,
} from "../lib/solve/topOptRust.js";

// The two objectives the panel offers: minimize compliance under a volume
// fraction (KOF-230) or minimize volume under a compliance limit (KOF-235).
export type TopOptObjective = "min_compliance" | "min_volume";

// How the element stresses are aggregated into the single max-stress constraint
// (KOF-236): P-norm or Kreisselmeier–Steinhauser.
export type StressAggregation = "pnorm" | "ks";

// How the design is represented and updated: SIMP (a density per element, MMA)
// or the reaction–diffusion level set (a nodal φ whose zero contour is the
// boundary — smooth instead of element-wise; solid models, min compliance only).
export type TopOptMethod = "simp" | "level_set";

// The numeric settings are held as the raw strings the user typed, exactly as
// the mesh-size fields are (KOF-222): there is no single meaningful range to
// clamp typing to (a compliance limit spans many orders of magnitude with the
// model's units), and keeping the text lets an in-progress or invalid edit
// round-trip through save/load without being coerced. useTopOpt parses and
// validates them when the run starts, and refuses to run while any is invalid.
export interface TopOptSettingsState {
  method: TopOptMethod;
  objective: TopOptObjective;
  // Constraint for min_compliance: target volume fraction ∈ (0, 1).
  volumeFraction: string;
  // Constraint for min_volume: the compliance ceiling (> 0, model work units).
  // May be left blank when the max-stress constraint bounds the run instead.
  complianceLimit: string;
  // Maximum von Mises stress constraint (KOF-236), available with either
  // objective: whether it is on, the limit σ_allow (> 0, the material's stress
  // units), and — advanced — the aggregation method and its parameter P.
  stressConstraint: boolean;
  maxStress: string;
  stressAggregation: StressAggregation;
  stressP: string;
  // SIMP penalty p (≥ 1), filter radius r_min (> 0, model length units; the
  // level set's regularization length ℓ when method is "level_set"; blank
  // leaves it to the mesh, see lib/solve/contracts.ts),
  // MMA move limit (∈ (0, 1]), iteration cap (integer > 0), and the
  // convergence tolerance on max |Δρ| (> 0).
  penalty: string;
  filterRadius: string;
  moveLimit: string;
  maxIterations: string;
  tolerance: string;
  // KOF-644
  keepLoadsAndSupportsSolid: boolean;
  // Project the SIMP design toward void and solid (KOF-249): without it the
  // filter leaves a band of intermediate density that no part can be made of.
  projection: boolean;
}

// A completed run's output: one density per element (solve/element order) plus
// the per-iteration history that drives the convergence plot (KOF-233), and
// whether the run converged, stopped at its iteration limit (KOF-412) or was
// cancelled (KOF-629).
export interface DensityResult extends TopOptConvergence {
  density: Float64Array;
  // Level-set runs only: φ per node, aligned with the store's `nodes` array.
  levelSet?: Float64Array;
  history: TopOptHistoryEntry[];
  // The settings the run was made with, for the analysis report (KOF-391);
  // the panel's fields can change after the run.
  run?: TopOptSettings;
  // As TopOptRunResult (lib/solve/topOptRust.ts) returns them; optional, as
  // a design made before KOF-629, or saved before KOF-671, has none.
  lengthScale?: number;
  fullCompliance?: number;
  loadPathBroken?: boolean;
}

// Sensible starting point. complianceLimit has no universal default — it is in
// the model's own work units — so it starts empty; choosing minimum volume
// fills it from the last run's full part when there is one (KOF-629).
export const DEFAULT_TOPOPT_SETTINGS: TopOptSettingsState = {
  method: "simp",
  objective: "min_compliance",
  volumeFraction: "0.5",
  complianceLimit: "",
  stressConstraint: false,
  maxStress: "",
  stressAggregation: "pnorm",
  stressP: "8",
  penalty: "3",
  // Blank: the optimizer sizes the filter from the mesh (KOF-629). A fixed
  // length is wrong for every mesh but one.
  filterRadius: "",
  moveLimit: "0.2",
  // The projection sharpens over five stages of at most 10 iterations, so a
  // projected run needs more than 50 to settle at its sharpest.
  maxIterations: "100",
  tolerance: "0.01",
  keepLoadsAndSupportsSolid: true,
  projection: true,
};

// The numeric fields, so the setter and the panel can iterate them generically.
export type TopOptNumericField = Exclude<
  keyof TopOptSettingsState,
  | "objective"
  | "method"
  | "stressConstraint"
  | "stressAggregation"
  | "keepLoadsAndSupportsSolid"
  | "projection"
>;

// Default aggregation parameter per method: the P-norm is tight at 8, while KS
// works on σ/σ_allow ≈ 1 and needs a larger P for the same tightness.
export const DEFAULT_STRESS_P: Record<StressAggregation, string> = {
  pnorm: "8",
  ks: "40",
};

export type TopOptView = "density" | "chart";

// The centre shows the convergence chart in place of the 3D view: Results →
// Density is open on its chart, with a run going or done.
export function topOptChartVisible(s: ModelState): boolean {
  if (
    s.mode !== "results" ||
    s.topOptView !== "chart" ||
    (s.densityResult === null && !selectRunning("optimize")(s))
  )
    return false;
  const { target } = s.treeSelection;
  if (target.type !== "item" || target.kind !== "plot") return false;
  return s.resultPlots.some(
    (p) => p.id === target.id && p.source === "density",
  );
}

// The design of the iteration currently being streamed from a running
// optimization (KOF-240), with the history so far and the settings the run
// was started with. Built from each progress message (streamLiveDesign) and
// cleared when a run starts or ends; cancelling keeps it as the result,
// marked as cancelled (keepCancelledDesign, KOF-629).
export interface LiveDensity {
  it: number;
  density: Float64Array;
  history: TopOptHistoryEntry[];
  levelSet?: Float64Array;
  loadPathBroken?: boolean;
  lengthScale: number;
  run: TopOptSettings;
}

// The last streamed design of a cancelled run, as a result that says so: it
// stopped at the iteration it was streamed at.
function cancelledDesign(live: LiveDensity): DensityResult {
  return {
    density: live.density,
    ...(live.levelSet === undefined ? {} : { levelSet: live.levelSet }),
    history: live.history,
    outcome: "cancelled",
    iterations: live.it,
    run: live.run,
    lengthScale: live.lengthScale,
    ...(live.loadPathBroken === undefined
      ? {}
      : { loadPathBroken: live.loadPathBroken }),
  };
}

// A minimum-volume limit to start from: twice the full part's compliance,
// i.e. half its stiffness, the counterpart of the volume fraction 0.5 a
// minimum-compliance run starts with. Two significant digits: a round number
// the user reads as a starting point, not as a result.
export function startingComplianceLimit(fullCompliance: number): string {
  if (!(Number.isFinite(fullCompliance) && fullCompliance > 0))
    throw new Error(
      `startingComplianceLimit: the full part's compliance must be > 0, got ${fullCompliance}`,
    );
  return String(Number((2 * fullCompliance).toPrecision(2)));
}

// The full part's compliance as far as the model has been solved: by a run,
// or by the solve for a minimum-volume limit.
function knownFullCompliance(
  s: Pick<ModelState, "densityResult" | "parkedDesign" | "fullPartCompliance">,
): number | null {
  const run = (s.densityResult ?? s.parkedDesign)?.fullCompliance;
  return run === undefined ? s.fullPartCompliance : run;
}

function fillComplianceLimit(
  s: Pick<ModelState, "topOpt" | "filledComplianceLimit">,
  fullCompliance: number,
): void {
  const limit = startingComplianceLimit(fullCompliance);
  s.topOpt.complianceLimit = limit;
  s.filledComplianceLimit = limit;
}

// The settings the panel describes are the ones `run` was made with.
function describesRun(state: TopOptSettingsState, run: TopOptSettings) {
  const { settings } = parseTopOptSettings(state);
  return settings !== null && sameTopOptSettings(settings, run);
}

// The length an empty radius field stands for, as far as a run has measured
// it: only a run that left the field empty, with the method now chosen,
// sized it the way auto would now (SIMP and the level set size it
// differently).
export function autoLengthOf(
  design: DensityResult | null,
  method: TopOptMethod,
): number | undefined {
  const run = design?.run;
  if (run === undefined || run.filterRadius !== "auto") return undefined;
  return run.method === method ? design?.lengthScale : undefined;
}

export interface TopOptSlice {
  topOpt: TopOptSettingsState;
  densityResult: DensityResult | null;
  // A finished design whose settings the panel no longer shows: it comes
  // back when they are set back (KOF-629). A model change drops it.
  parkedDesign: DensityResult | null;
  liveDensity: LiveDensity | null;
  // A run asked for from outside the Optimize panel (KOF-412: "Run again" on
  // Results). The panel starts it when it mounts, and clears the request.
  topOptRunRequested: boolean;
  // What the centre shows for Results → Density: the density in 3D (live
  // while a run goes) or the convergence chart in place of the 3D view, like
  // the mesh refinement study's.
  topOptView: TopOptView;
  // Why the last run failed, for whichever panel is open: the run hands off to
  // Results as it starts, so the Optimize panel is gone by the time it fails.
  topOptError: FailureNotice | null;
  fullPartCompliance: number | null;
  fullPartWanted: boolean;
  // Tells a limit the app filled (KOF-629) from one the user typed.
  filledComplianceLimit: string | null;
  // The opened file's design has no recorded load-path check (KOF-671) and
  // none was started: useTopOpt starts one.
  loadPathCheckWanted: boolean;

  setTopOptMethod(method: TopOptMethod): void;
  setTopOptObjective(objective: TopOptObjective): void;
  setTopOptSetting(field: TopOptNumericField, value: string): void;
  setStressConstraint(enabled: boolean): void;
  setKeepLoadsAndSupportsSolid(keep: boolean): void;
  setTopOptProjection(project: boolean): void;
  setStressAggregation(aggregation: StressAggregation): void;
  setDensityResult(result: DensityResult | null): void;
  setLiveDensity(live: LiveDensity | null): void;
  // Take one streamed iteration of the run made with `run`: its design, and
  // the history it adds to what the store holds.
  streamLiveDesign(step: StreamedIteration, run: TopOptSettings): void;
  // Keep the running optimization's last streamed design as the result,
  // marked as cancelled: called as the user cancels it (useTopOpt).
  keepCancelledDesign(): void;
  // A run starts: the design it replaces goes, so the run's own live design
  // and chart show, not the previous run's until the first iteration; and
  // Results → Density opens, in the same update (showTopOptResult).
  startTopOptRun(): void;
  setTopOptView(view: TopOptView): void;
  setTopOptError(error: FailureNotice | null): void;
  setFullPartCompliance(compliance: number): void;
  abandonFullPart(): void;
  // The check is started; one that fails or is cancelled does not start
  // again by itself.
  takeLoadPathCheck(): void;
  setLoadPathCheck(check: LoadPathCheck): void;
  // Open Results → Density, adding its plot when there is none yet: where a
  // run goes as it starts.
  showTopOptResult(): void;
  rerunTopOpt(): void;
  clearTopOptRunRequest(): void;
}

// Results → Density, adding its plot when there is none yet. The view stays
// as the user left it: a rerun from the chart stays on the chart.
function openTopOptResult(s: ModelState): void {
  const plot = ensurePlot(s, "density");
  s.mode = "results";
  endPickSessionOutside(s, s.mode);
  s.treeSelection = {
    group: "results",
    target: { type: "item", kind: "plot", id: plot.id },
  };
  showPlot(s, plot);
}

export const createTopOptSlice: SliceCreator<TopOptSlice> = (set) => ({
  topOpt: { ...DEFAULT_TOPOPT_SETTINGS },
  densityResult: null,
  parkedDesign: null,
  liveDensity: null,
  topOptRunRequested: false,
  topOptView: "density",
  topOptError: null,
  fullPartCompliance: null,
  fullPartWanted: false,
  filledComplianceLimit: null,
  loadPathCheckWanted: false,

  // Changing any setting makes an existing density stale — it was computed with
  // the previous setup. Set it aside so the Optimize/Results nav steps no
  // longer read as complete and Results stops showing a density that no longer
  // matches the configured run; setting the fields back brings it back.
  setTopOptMethod: (method) =>
    set((s) => {
      s.topOpt.method = method;
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  // Minimum compliance starts without a stress limit: one left on from a
  // minimum-volume setup would bound a run nobody asked to bound (KOF-629).
  // Minimum volume needs a limit: an empty one starts at twice the full
  // part's compliance, which a run has measured or useTopOpt solves for.
  setTopOptObjective: (objective) =>
    set((s) => {
      if (objective === s.topOpt.objective) return;
      s.topOpt.objective = objective;
      s.fullPartWanted = false;
      if (objective === "min_compliance") s.topOpt.stressConstraint = false;
      if (
        objective === "min_volume" &&
        s.topOpt.complianceLimit.trim() === ""
      ) {
        const full = knownFullCompliance(s);
        if (full === null) s.fullPartWanted = true;
        else fillComplianceLimit(s, full);
      }
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  setTopOptSetting: (field, value) =>
    set((s) => {
      s.topOpt[field] = value;
      if (field === "complianceLimit") s.fullPartWanted = false;
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  setStressConstraint: (enabled) =>
    set((s) => {
      s.topOpt.stressConstraint = enabled;
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  setKeepLoadsAndSupportsSolid: (keep) =>
    set((s) => {
      s.topOpt.keepLoadsAndSupportsSolid = keep;
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  setTopOptProjection: (project) =>
    set((s) => {
      s.topOpt.projection = project;
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  // Switching method resets P to that method's default: a P-norm exponent and a
  // KS parameter live on different scales, so carrying one over is never right.
  setStressAggregation: (aggregation) =>
    set((s) => {
      s.topOpt.stressAggregation = aggregation;
      s.topOpt.stressP = DEFAULT_STRESS_P[aggregation];
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  setDensityResult: (result) =>
    set((s) => {
      s.densityResult = result;
      s.parkedDesign = null;
      // A completed run is the freshly produced output; make Results show it in
      // preference to any static result left from an earlier solve.
      if (result) {
        s.activeResult = "density";
        ensurePlot(s, "density");
      }
    }),
  setLiveDensity: (live) =>
    set((s) => {
      s.liveDensity = live;
    }),
  streamLiveDesign: (step, run) =>
    set((s) => {
      const held = s.liveDensity?.history ?? [];
      if (step.historyFrom > held.length)
        throw new Error(
          `streamLiveDesign: the streamed history starts at entry ${step.historyFrom}, but only ${held.length} are held`,
        );
      // Appended in place: the draft copies the array once per message, not
      // its entries, and the worker sends each entry once.
      held.length = step.historyFrom;
      held.push(...step.history);
      s.liveDensity = {
        it: step.it,
        density: step.density,
        history: held,
        ...(step.levelSet === undefined ? {} : { levelSet: step.levelSet }),
        ...(step.loadPathBroken === undefined
          ? {}
          : { loadPathBroken: step.loadPathBroken }),
        lengthScale: step.lengthScale,
        run,
      };
    }),
  keepCancelledDesign: () =>
    set((s) => {
      if (!selectRunning("optimize")(s) || s.liveDensity === null) return;
      s.densityResult = cancelledDesign(s.liveDensity);
      s.parkedDesign = null;
      s.activeResult = "density";
      ensurePlot(s, "density");
    }),
  startTopOptRun: () =>
    set((s) => {
      s.densityResult = null;
      s.liveDensity = null;
      openTopOptResult(s);
    }),
  // Run an optimization that did not converge again: a capped one with twice
  // its iteration limit, a cancelled one with the same. It starts from
  // scratch: the optimizers take no starting design. The design it replaces
  // is cleared, so the new run's live design shows.
  rerunTopOpt: () =>
    set((s) => {
      const run = s.densityResult;
      if (run === null)
        throw new Error(
          "rerunTopOpt: there is no optimization result to run again",
        );
      s.topOpt.maxIterations = rerunIterationLimit(run, s.topOpt.maxIterations);
      s.densityResult = null;
      s.parkedDesign = null;
      s.topOptRunRequested = true;
    }),
  setFullPartCompliance: (compliance) =>
    set((s) => {
      s.fullPartCompliance = compliance;
      if (!s.fullPartWanted) return;
      s.fullPartWanted = false;
      fillComplianceLimit(s, compliance);
      settingsChanged(s, (run) => describesRun(s.topOpt, run));
    }),
  abandonFullPart: () =>
    set((s) => {
      s.fullPartWanted = false;
    }),
  takeLoadPathCheck: () =>
    set((s) => {
      s.loadPathCheckWanted = false;
    }),
  // A look at other settings while it was checked has set the design aside.
  setLoadPathCheck: ({ loadPathBroken, lengthScale }) =>
    set((s) => {
      const design = s.densityResult ?? s.parkedDesign;
      if (design === null)
        throw new Error("setLoadPathCheck: there is no design it was made of");
      design.loadPathBroken = loadPathBroken;
      design.lengthScale = lengthScale;
    }),
  setTopOptView: (view) =>
    set((s) => {
      s.topOptView = view;
    }),
  setTopOptError: (error) =>
    set((s) => {
      s.topOptError = error;
    }),
  showTopOptResult: () => set(openTopOptResult),
  clearTopOptRunRequest: () =>
    set((s) => {
      s.topOptRunRequested = false;
    }),
});
