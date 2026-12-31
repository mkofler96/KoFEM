// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results slice: solver output, solve settings, and the app's stage
// transitions (mode navigation).

import type { ThinWallCheck } from "../lib/solve/thinWall";
import { CONTACT_FIELDS, type ContactResult } from "../lib/contact";
import { PLANE_FIELDS, type PlaneResult } from "../lib/planeResult";
import type { ModelState, SliceCreator } from "./modelStore";
import type { HandCheck } from "../lib/handCheck";
import { anchorAtPoint, type ResultProbe } from "../lib/resultProbe";
import type { ReactionSummary } from "../lib/solve/reactions";
import { modeSelection, applyTreeSelection } from "./viewSlice";
import { ensurePlot } from "./studySlice";
import { endPickSessionOutside } from "./pickSlice";
import type { Convergence, Preconditioner } from "../lib/solve/amg";
import type { SolveRoute } from "../lib/solve/route";
import {
  AVERAGING_METHODS,
  DEFAULT_AVERAGING,
  type ResultAveraging,
} from "../lib/resultAveraging";
import type { LargeDeformation } from "../workers/solverTypes";
import {
  DEFAULT_LOAD_INCREMENTS,
  isLoadIncrementCount,
  MAX_LOAD_INCREMENTS,
} from "../lib/solve/largeDeformation";
import type { Material } from "./materialSlice";
import type { Property } from "./geometrySlice";
import { invalidateStaticResult } from "./invalidateResults";
import { editEveryView, editView, redrawField } from "./plotView";
import {
  SHELL_SURFACES,
  STRESS_FIELDS,
  type ElementStress,
  type ShellSurface,
} from "../lib/stressFields";
export {
  SHELL_SURFACES,
  STRESS_FIELDS,
  isStressField,
  type ElementStress,
  type ShellSurface,
  type StressField,
} from "../lib/stressFields";

export interface SolverResult {
  displacements: Float64Array;
  vonMises?: Float64Array;
  // Absent on a result solved or saved before stress components existed.
  stress?: ElementStress;
  // θx, θy, θz per node, NaN at a node without rotations: a beam's section
  // turns with its axis (KOF-552). Present only on a model with beams.
  rotations?: Float64Array;
  // Each support's reaction and the applied load (KOF-387); absent on a
  // result that did not come from a static solve here (a saved file).
  reactions?: ReactionSummary | null;
  // The contact pressure and status of every contact's slave nodes, in store
  // node ids (KOF-485); absent without contact.
  contact?: ContactResult | null;
  // The out-of-plane σzz or εzz of a 2D solve (KOF-522); absent on a 3D one.
  plane?: PlaneResult | null;
  // How the linear solve of an all-solid model ended; absent on the other
  // paths, with contact or large deformation, and on a saved file.
  convergence?: Convergence;
  // How the solve ran, for the analysis report (KOF-391); absent on a result
  // that did not come from a static solve here (a saved file).
  run?: SolveRun;
  // The thin-wall check of this result (KOF-665): it reads the solved
  // bending, so it goes with the result. Absent where it did not run.
  thinWalls?: ThinWallCheck;
}

// What a static solve was run with: its path, its preconditioner, the element
// order, the warnings the Solve panel showed when it started, and the
// materials and body properties it solved. A change of what the solve read
// clears the result, but a material's name or density can be edited under it,
// so the report reads the materials from here.
export interface SolveRun {
  path: SolveRoute["path"];
  preconditioner: Preconditioner;
  elementOrder: number;
  // The large deformation solved, or null for the linear solve.
  largeDeformation: LargeDeformation | null;
  warnings: string[];
  materials: Material[];
  properties: Property[];
}

export const RESULT_TYPES = [
  "Displacement (magnitude)",
  "Ux",
  "Uy",
  "Uz",
  "Von Mises stress",
  ...STRESS_FIELDS,
  ...CONTACT_FIELDS,
  ...PLANE_FIELDS,
] as const;
export type ResultType = (typeof RESULT_TYPES)[number];

export type AppMode =
  "geometry" | "constraints" | "solve" | "optimize" | "results";

// User-chosen colorbar limits, in the units of the displayed result field.
export interface LegendRange {
  min: number;
  max: number;
}

// The section plane of Results (KOF-390): normal to x, y or z (axis 0, 1, 2)
// at `position`, a fraction 0…1 of the model's extent along the axis as drawn,
// keeping the part below it, or above it when `flipped`.
export interface ResultSection {
  axis: 0 | 1 | 2;
  position: number;
  flipped: boolean;
}

// Which pipeline produced the result currently on display. Both a static solve
// (`result`) and a topology-optimization run (`densityResult`) hand off to
// Results, and a model can carry both at once (solve, then optimize). This
// discriminator records the most recently completed of the two so Results shows
// the run the user just launched, not the older field left in the store.
export type ActiveResult = "static" | "density";

export interface ResultsSlice {
  result: SolverResult | null;
  resultType: ResultType;
  activeResult: ActiveResult;
  // FE polynomial order for the solve: 1 = linear, 2 = quadratic (second-order).
  // Quadratic elements resolve bending and stress gradients far better at the
  // cost of more DOFs and a slower solve (issue #215).
  elementOrder: number;
  // CG preconditioner; null = first the model runs (solverChoice).
  solverMethod: Preconditioner | null;
  // Large deformation (KOF-486): solve the solids as Neo-Hookean over
  // `loadIncrements` load increments instead of the linear solve. The count is
  // kept while the option is off.
  largeDeformation: boolean;
  loadIncrements: number;
  // Colorbar limits for the displayed field, or null for the field's own
  // min/max. A single stress concentration otherwise takes the whole colour
  // map and flattens everything else to blue, hiding the second-highest
  // stressed region (#390); clamping to a manual range brings it back. The
  // shown plot's, as are resultAveraging, probes and deformScale (plotView).
  legendRange: LegendRange | null;
  // The shell surface the stress components are read on. Von Mises is always
  // the worse of the two surfaces; a solid element ignores the choice.
  shellSurface: ShellSurface;
  resultAveraging: ResultAveraging;
  mode: AppMode;
  hasStarted: boolean;
  // The closed-form check the loaded example carries (KOF-261), shown beside
  // its result. Null for any model the user built or imported.
  handCheck: HandCheck | null;
  // Points the user clicked on the result to read it (KOF-389). A probe on a
  // CAD face is kept through a re-mesh and read on the new mesh; one on a
  // triangle without a CAD face goes with its mesh.
  probes: ResultProbe[];
  nextProbeId: number;
  // Whether a click on the result places a probe.
  probing: boolean;
  // Whether the min and max probes mark where the plotted field peaks.
  showExtremeProbes: boolean;
  // The section plane drawn: the shown plot's cut (studySlice), or null for
  // the whole model.
  section: ResultSection | null;
  // Whether Results shows the min and max of the field on the cut.
  showSectionRange: boolean;
  // The min and max of the plotted field on the cut, as the viewport's
  // section layer measured it; null with no section or nothing cut.
  sectionRange: LegendRange | null;
  // Why the section could not be drawn (the Rust module failed to load, or
  // the cut refused its input), or null.
  sectionError: string | null;

  // The shown load case's result alone: the others are no longer solved. A
  // solve of every case is setLoadCaseResults.
  setResult(result: SolverResult): void;
  setResultType(t: ResultType): void;
  setElementOrder(order: number): void;
  setSolverMethod(method: Preconditioner): void;
  setLargeDeformation(on: boolean): void;
  // Throws unless `count` is a whole number from 1 to MAX_LOAD_INCREMENTS.
  setLoadIncrements(count: number): void;
  setLegendRange(range: LegendRange | null): void;
  setShellSurface(surface: ShellSurface): void;
  // Throws for an unknown method or a threshold outside 0 to 1.
  setResultAveraging(averaging: ResultAveraging): void;
  setProbing(on: boolean): void;
  setShowExtremeProbes(on: boolean): void;
  setShowSectionRange(on: boolean): void;
  setSectionRange(range: LegendRange | null): void;
  setSectionError(message: string | null): void;
  addProbe(
    point: [number, number, number],
    anchor: { cadFaceId: number } | { triangle: [number, number, number] },
  ): void;
  // A probe at a point given by its coordinates, on the surface triangle
  // nearest it (KOF-447). Throws when the mesh has no surface to place it on.
  addProbeAt(point: [number, number, number]): void;
  removeProbe(id: number): void;

  // Mode navigation
  setMode(mode: AppMode): void;
}

/** Show the result a static solve just finished with. */
export function showStaticResult(s: ModelState, result: SolverResult): void {
  s.result = result;
  s.resultType = "Displacement (magnitude)";
  // Limits set on the last result's values do not fit the new ones.
  editEveryView(s, (view) => {
    view.legendRanges = {};
  });
  // It, not any earlier density field, is what Results should show.
  s.activeResult = "static";
  ensurePlot(s, "static");
}

export const createResultsSlice: SliceCreator<ResultsSlice> = (set) => ({
  result: null,
  resultType: "Displacement (magnitude)",
  activeResult: "static",
  // Default to linear: it's fast and reliable for every mesh size. Quadratic is
  // an opt-in upgrade (Solver settings) — far more accurate but ~8× the DOFs.
  elementOrder: 1,
  solverMethod: null,
  largeDeformation: false,
  loadIncrements: DEFAULT_LOAD_INCREMENTS,
  legendRange: null,
  shellSurface: "top",
  resultAveraging: DEFAULT_AVERAGING,
  mode: "geometry",
  hasStarted: false,
  handCheck: null,
  probes: [],
  nextProbeId: 1,
  probing: false,
  showExtremeProbes: true,
  section: null,
  showSectionRange: false,
  sectionRange: null,
  sectionError: null,

  setResult: (result) =>
    set((s) => {
      s.loadCaseResults =
        s.activeLoadCaseId === null
          ? []
          : [{ loadCaseId: s.activeLoadCaseId, result }];
      showStaticResult(s, result);
    }),
  // Switching the field changes both the quantity and its unit, so the
  // limits drawn are the ones set for the new field, if any.
  setResultType: (t) =>
    set((s) => {
      s.resultType = t;
      redrawField(s);
    }),
  // The element order and the large deformation change the static solve's
  // answer, so they clear its result; the optimization reads neither, so its
  // design stands. The preconditioner changes only how the answer is found.
  setElementOrder: (order) =>
    set((s) => {
      if (order !== s.elementOrder) invalidateStaticResult(s);
      s.elementOrder = order;
    }),
  setSolverMethod: (method) =>
    set((s) => {
      s.solverMethod = method;
    }),
  setLargeDeformation: (on) =>
    set((s) => {
      if (on !== s.largeDeformation) invalidateStaticResult(s);
      s.largeDeformation = on;
    }),
  // The linear solve does not read the increments (largeDeformationSetting).
  setLoadIncrements: (count) =>
    set((s) => {
      if (!isLoadIncrementCount(count))
        throw new Error(
          `load increments must be a whole number from 1 to ${MAX_LOAD_INCREMENTS}, got ${count}`,
        );
      if (s.largeDeformation && count !== s.loadIncrements)
        invalidateStaticResult(s);
      s.loadIncrements = count;
    }),
  setShellSurface: (surface) =>
    set((s) => {
      if (!SHELL_SURFACES.includes(surface))
        throw new Error(`unknown shell surface ${JSON.stringify(surface)}`);
      s.shellSurface = surface;
      editView(s, (view) => {
        delete view.legendRanges[s.resultType];
      });
    }),
  // The field's values change with the averaging, so manual limits picked
  // for the old ones go back to auto, as for a new surface.
  setResultAveraging: (averaging) =>
    set((s) => {
      if (!AVERAGING_METHODS.includes(averaging.method))
        throw new Error(
          `unknown nodal averaging ${JSON.stringify(averaging.method)}`,
        );
      if (!(averaging.threshold >= 0 && averaging.threshold <= 1))
        throw new Error(
          `an averaging threshold is a share from 0 to 1, got ${averaging.threshold}`,
        );
      editView(s, (view) => {
        view.averaging = { ...averaging };
        view.legendRanges = {};
      });
    }),
  setLegendRange: (range) =>
    set((s) => {
      if (
        range !== null &&
        !(
          Number.isFinite(range.min) &&
          Number.isFinite(range.max) &&
          range.max > range.min
        )
      )
        throw new Error(
          `legend range needs finite limits with min < max, got min=${range?.min}, max=${range?.max}`,
        );
      editView(s, (view) => {
        if (range === null) delete view.legendRanges[s.resultType];
        else view.legendRanges[s.resultType] = { ...range };
      });
    }),

  setProbing: (on) =>
    set((s) => {
      s.probing = on;
    }),
  setShowExtremeProbes: (on) =>
    set((s) => {
      s.showExtremeProbes = on;
    }),
  setShowSectionRange: (on) =>
    set((s) => {
      s.showSectionRange = on;
    }),
  setSectionRange: (range) =>
    set((s) => {
      s.sectionRange = range;
    }),
  setSectionError: (message) =>
    set((s) => {
      s.sectionError = message;
    }),
  addProbe: (point, anchor) =>
    set((s) => {
      if (!point.every(Number.isFinite))
        throw new Error(`probe point must be finite, got ${point.join(", ")}`);
      const id = s.nextProbeId++;
      editView(s, (view) => {
        view.probes.push(
          "cadFaceId" in anchor
            ? { id, point, cadFaceId: anchor.cadFaceId }
            : { id, point, triangle: anchor.triangle },
        );
      });
    }),
  addProbeAt: (point) =>
    set((s) => {
      const anchor = anchorAtPoint(point, {
        nodes: s.nodes,
        elements: s.elements,
        properties: s.properties,
        surfaceTriangles: s.surfaceTriangles,
        surfaceFaceIds: s.surfaceFaceIds,
      });
      const id = s.nextProbeId++;
      editView(s, (view) => {
        view.probes.push({ id, ...anchor });
      });
    }),
  removeProbe: (id) =>
    set((s) => {
      if (!s.probes.some((p) => p.id === id))
        throw new Error(`no probe P${id} to remove`);
      editView(s, (view) => {
        view.probes = view.probes.filter((p) => p.id !== id);
      });
    }),

  setMode: (mode) =>
    set((s) => {
      s.mode = mode;
      // Clicks place probes only on the result they read.
      if (mode !== "results") s.probing = false;
      endPickSessionOutside(s, mode);
      applyTreeSelection(s, modeSelection(mode, s));
    }),
});
