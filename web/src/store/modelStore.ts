// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Thin combiner (issue #202): the model store is assembled from focused
// slices, each owning one area of state:
//
//   geometrySlice — nodes/elements, imported CAD geometry, meshing pipeline
//   materialSlice — material definitions + CRUD
//   boundarySlice — BC / load groups and the solver-facing flat arrays
//   loadCaseSlice — the load cases, the one shown, and their results
//   tieSlice      — bonded tie connections between two surfaces
//   contactSlice  — frictionless contacts between two surfaces
//   couplingSlice — surface-to-point couplings and their reference nodes
//   pickSlice     — viewport face-pick session (selection, tie/coupling drafts)
//   boundaryGroups / boundaryRebuild — the BC / load group model and the pure
//                   derivation of the solver arrays from it, no Zustand
//   invalidateResults — clears what was computed from the model, for every
//                   setter that changes what a solve reads
//   resultsSlice  — solver output, solve settings, stage transitions
//   runSlice      — what the solver worker is busy with, one run at a time
//   viewSlice     — transient viewport presentation settings
//
// Whole-model lifecycle actions that cut across every slice (loadAnalysis,
// reset) live here. All public types and helpers are re-exported so consumers
// keep importing from "store/modelStore".

import { create } from "zustand";
import type { StateCreator } from "zustand";
import { immer } from "zustand/middleware/immer";
import type { AnalysisState } from "../lib/analysisFile";
import { DEFAULT_REFINEMENT_INPUT } from "../lib/refinementStudy";
import { bodiesLeftOutOfMesh } from "../lib/suppressBodies";
import {
  DEFAULT_MAX_ELEMENT_SIZE,
  DEFAULT_MIN_ELEMENT_SIZE,
} from "../lib/meshSizing";
import {
  createGeometrySlice,
  suggestSizes,
  type GeometrySlice,
} from "./geometrySlice";
import {
  createMaterialSlice,
  defaultMaterial,
  MATERIAL_PALETTE,
  type MaterialSlice,
} from "./materialSlice";
import { createBoundarySlice, type BoundarySlice } from "./boundarySlice";
import { rebuildConstraints, rebuildShownLoads } from "./boundaryRebuild";
import { createLoadCaseSlice, type LoadCaseSlice } from "./loadCaseSlice";
import { resetLoadCases } from "../lib/loadCases";
import { createTieSlice, type TieSlice } from "./tieSlice";
import { createContactSlice, type ContactSlice } from "./contactSlice";
import { createCouplingSlice, type CouplingSlice } from "./couplingSlice";
import { createPickSlice, type PickSlice } from "./pickSlice";
import { createResultsSlice, type ResultsSlice } from "./resultsSlice";
import { DEFAULT_LOAD_INCREMENTS } from "../lib/solve/largeDeformation";
import {
  createTopOptSlice,
  DEFAULT_TOPOPT_SETTINGS,
  type TopOptSlice,
} from "./topOptSlice";
import { invalidateResults } from "./invalidateResults";
import { lacksLoadPathCheck } from "../lib/topOptConvergence";
import { NOTHING_WAITS } from "../lib/waitingGroups";
import {
  createStudySlice,
  ensurePlot,
  newPlot,
  type StudySlice,
} from "./studySlice";
import { drawNewView } from "./plotView";
import { createRunSlice, type RunSlice } from "./runSlice";
import {
  createViewSlice,
  DEFAULT_DENSITY_THRESHOLD,
  addSelection,
  applyTreeSelection,
  itemSelection,
  modeSelection,
  noHiddenBoundary,
  type ViewSlice,
} from "./viewSlice";

export type {
  Node,
  ElementType,
  Property,
  Element,
  GeometryFormat,
  StepTessellation,
  VolMesh,
  GeometryVersion,
  SplitMode,
  MeshSizes,
} from "./geometrySlice";
export type { Material } from "./materialSlice";
export type {
  BcFaceEntry,
  NamedBcGroup,
  LoadKind,
  NamedLoadGroup,
} from "./boundaryGroups";
export { loadKind, loadComponents } from "./boundaryGroups";
export type { Constraint, Load, SurfaceLoad } from "./boundaryRebuild";
export type { TieGroup, TieSide } from "./tieSlice";
export { tieFaces, DEFAULT_TIE_DISTANCE, DEFAULT_TIE_METHOD } from "./tieSlice";
export type { ContactGroup } from "./contactSlice";
export { contactFaces } from "./contactSlice";
export type { CouplingGroup } from "./couplingSlice";
export type { FaceSelection, PickMode } from "./pickSlice";
export type { TieExtent, TieMethod } from "../lib/tie";
export type { PickGeometry } from "../lib/facePick";
export type { CouplingKind, ReferencePointOption } from "../lib/coupling";
export { ALL_DOFS, referencePointOptions } from "../lib/coupling";
export type {
  SolverResult,
  SolveRun,
  ResultType,
  AppMode,
  LegendRange,
  ResultSection,
} from "./resultsSlice";
export { RESULT_TYPES } from "./resultsSlice";
export type {
  TopOptMethod,
  TopOptObjective,
  StressAggregation,
  TopOptSettingsState,
  TopOptNumericField,
  DensityResult,
  LiveDensity,
  TopOptView,
} from "./topOptSlice";
export { DEFAULT_TOPOPT_SETTINGS } from "./topOptSlice";
export type { LoadCase } from "../lib/loadCases";
export type { LoadCaseResult } from "./loadCaseSlice";
export type { LoadDisplay, ViewRepr } from "./viewSlice";
export type { Study, StudyKind, ResultPlot } from "./studySlice";

// Whole-model lifecycle actions — they touch every slice, so they live in the
// combiner rather than in any single slice.
interface AnalysisActions {
  loadAnalysis(analysis: AnalysisState): void;
  reset(): void;
}

export type ModelState = GeometrySlice &
  MaterialSlice &
  BoundarySlice &
  LoadCaseSlice &
  TieSlice &
  ContactSlice &
  CouplingSlice &
  PickSlice &
  ResultsSlice &
  TopOptSlice &
  StudySlice &
  RunSlice &
  ViewSlice &
  AnalysisActions;

// Common shape of a slice creator: `set` drafts the full combined state, so
// cross-slice transitions (e.g. a new mesh clearing BC groups and results)
// stay type-checked against the whole store.
export type SliceCreator<T> = StateCreator<
  ModelState,
  [["zustand/immer", never]],
  [],
  T
>;

const createAnalysisActions: SliceCreator<AnalysisActions> = (set) => ({
  // Restore a complete analysis parsed from a saved .vtu file — the inverse
  // of serializeAnalysis. Keeps the saved named groups, results, and
  // view/mode state instead of rebuilding.
  loadAnalysis: (a) =>
    set((s) => {
      s.nodes = a.nodes;
      s.elements = a.elements;
      // Analyses saved before per-body colours (issue #353) carry no material
      // colour — backfill from the palette so the geometry view can paint them.
      s.materials = a.materials.map((m, i) => ({
        ...m,
        color: m.color ?? MATERIAL_PALETTE[i % MATERIAL_PALETTE.length],
      }));
      s.properties = a.properties;
      // Read the mesh-time suppression from the saved mesh, not from the saved
      // flags: a body suppressed or restored after meshing and saved without
      // re-meshing must still block the solve until it is re-meshed.
      s.meshSuppressedIds =
        a.nodes.length > 0 ? bodiesLeftOutOfMesh(a.properties, a.elements) : [];
      s.meshRemovedInterfaceIds = a.meshRemovedInterfaceIds;
      s.bcGroups = a.bcGroups;
      s.loadGroups = a.loadGroups;
      s.tieGroups = a.tieGroups;
      s.contactGroups = a.contactGroups;
      s.couplingGroups = a.couplingGroups;
      s.waitingGroups = a.waitingGroups;
      s.temperature = a.temperature;
      s.acceleration = a.acceleration;
      s.constraints = rebuildConstraints(a.bcGroups);
      s.loadCases = a.loadCases;
      s.activeLoadCaseId = a.activeLoadCaseId;
      s.nextLoadCaseId = a.nextLoadCaseId;
      s.loadCaseResults = a.loadCaseResults;
      s.nextBcGroupId = a.nextBcGroupId;
      s.nextLoadGroupId = a.nextLoadGroupId;
      s.nextTieGroupId = a.nextTieGroupId;
      s.nextContactGroupId = a.nextContactGroupId;
      s.nextCouplingGroupId = a.nextCouplingGroupId;
      s.nextFaceEntryId = a.nextFaceEntryId;
      s.nextMatId = a.nextMatId;
      s.stepSurface = a.stepSurface;
      // A file that records the sizes its mesh was made with opens with them in
      // the settings; one that does not starts at the geometry's suggestion.
      s.meshSizes = a.meshSizes;
      if (a.meshSizes) {
        s.maxElementSize = String(a.meshSizes.max);
        s.minElementSize = String(a.meshSizes.min);
      } else suggestSizes(s, a.stepSurface);
      s.faceSizes = a.faceSizes;
      s.faceSizePicking = false;
      s.faceSizePickIds = [];
      s.bodySizePicking = false;
      s.bodySizePickId = null;
      s.interfaces = a.interfaces;
      s.highlightInterfaceId = null;
      s.highlightTreeItem = null;
      s.hiddenBoundary = noHiddenBoundary();
      // Saved analyses carry the tessellated surface and the CAD faces'
      // measures but not the original STEP file, so re-meshing a loaded
      // analysis requires re-importing the STEP.
      s.stepBytes = null;
      s.geometryFormat = "step";
      s.cadFaces = a.cadFaces;
      s.geometryHistory = [];
      s.geometryEdits = a.geometryEdits;
      s.splitPicking = false;
      s.splitFaceIds = [];
      s.splitDraft = null;
      s.splitError = null;
      s.remeshNotice = null;
      s.meshOverlaps = [];
      s.volMesh = a.volMesh;
      s.surfaceTriangles = a.surfaceTriangles;
      s.surfaceFaceIds = a.surfaceFaceIds;
      s.midSurfaceLinks = a.midSurfaceLinks;
      rebuildShownLoads(s);
      s.shellRoutes = a.shellRoutes;
      s.planeMesh = a.planeMesh;
      s.planeBasisPick = null;
      s.planeCutDraft = null;
      s.modelName = a.modelName;
      s.result = a.result;
      s.resultType = a.resultType;
      s.elementOrder = a.elementOrder;
      s.largeDeformation = a.largeDeformation;
      s.loadIncrements = a.loadIncrements;
      s.generalContact = a.generalContact;
      s.handCheck = a.handCheck;
      s.probing = false;
      // A saved analysis opens on its static result.
      s.activeResult = "static";
      // TO settings persist with the analysis, and so does a finished run
      // (KOF-632). Files written before TO existed carry no block — fall back
      // to the defaults.
      // eslint-disable-next-line kofem/no-silent-fallback -- topOpt is genuinely optional: pre-TO analysis files carry no settings block, and the defaults are the intended starting setup, not fabricated solver data
      s.topOpt = a.topOpt ?? { ...DEFAULT_TOPOPT_SETTINGS };
      s.densityResult = a.densityResult;
      s.loadPathCheckWanted =
        a.densityResult !== null && lacksLoadPathCheck(a.densityResult);
      s.parkedDesign = null;
      s.liveDensity = null;
      s.viewRepr = a.viewRepr;
      s.densityThreshold = DEFAULT_DENSITY_THRESHOLD;
      // Studies are not saved. A meshed analysis reopens with the
      // static study its supports and loads describe — and with the
      // optimization of it when it was saved in that step or with a finished
      // run — and a saved result with its field plotted.
      s.studies =
        a.nodes.length > 0
          ? [{ id: 1, kind: "static", number: 1, staticId: null }]
          : [];
      if (
        a.nodes.length > 0 &&
        (a.mode === "optimize" || a.densityResult !== null)
      )
        s.studies.push({
          id: 2,
          kind: "topopt",
          number: 1,
          staticId: 1,
        });
      s.nextStudyId = s.studies.length + 1;
      // A file that saved its plots reopens with them, each with its own
      // settings and probes (KOF-632); an older one with a plot of each run.
      if (a.resultPlots !== null) {
        s.resultPlots = a.resultPlots;
        s.nextPlotId = Math.max(...a.resultPlots.map((p) => p.id)) + 1;
      } else {
        s.resultPlots = a.result ? [newPlot(1, "static", a.resultType)] : [];
        s.nextPlotId = s.resultPlots.length + 1;
        if (a.densityResult !== null) ensurePlot(s, "density");
      }
      s.nextProbeId =
        Math.max(
          0,
          ...s.resultPlots.flatMap((p) =>
            p.view.probes.map((probe) => probe.id),
          ),
        ) + 1;
      // Nothing is shown yet: the tree selection below shows a plot and draws
      // its settings.
      drawNewView(s);
      s.shownPlotId = null;
      s.showReactions = false;
      s.reactionsShown = false;
      s.section = null;
      s.refinementStudy = null;
      s.refinementLevelShown = null;
      s.refinementInput = { ...DEFAULT_REFINEMENT_INPUT };
      s.mode = a.mode;
      applyTreeSelection(
        s,
        a.mode === "results" && a.shownPlotId !== null
          ? itemSelection("results", "plot", a.shownPlotId)
          : modeSelection(a.mode, s),
      );
      s.stepImportError = null;
      s.activeRun = null;
      s.selectedFace = null;
      s.pendingFaces = [];
      s.pickMode = null;
      s.pickTargetGroupId = null;
      s.pickTieSide = "a";
      s.tieDraft = { a: [], b: [] };
      s.couplingDraft = null;
      s.hasStarted = true;
      s.fitViewTrigger++;
    }),

  reset: () =>
    set((s) => {
      s.nodes = [];
      s.elements = [];
      s.materials = [defaultMaterial()];
      s.properties = [{ id: 1, materialId: 1 }];
      s.meshSuppressedIds = [];
      s.meshRemovedInterfaceIds = [];
      s.meshSizes = null;
      s.faceSizes = [];
      s.faceSizePicking = false;
      s.faceSizePickIds = [];
      s.bodySizePicking = false;
      s.bodySizePickId = null;
      s.maxElementSize = String(DEFAULT_MAX_ELEMENT_SIZE);
      s.minElementSize = String(DEFAULT_MIN_ELEMENT_SIZE);
      s.bcGroups = [];
      s.loadGroups = [];
      s.tieGroups = [];
      s.contactGroups = [];
      s.couplingGroups = [];
      s.waitingGroups = NOTHING_WAITS;
      s.temperature = null;
      s.acceleration = null;
      s.constraints = [];
      s.loads = [];
      s.surfaceLoads = [];
      resetLoadCases(s);
      s.nextBcGroupId = 1;
      s.nextLoadGroupId = 1;
      s.nextTieGroupId = 1;
      s.nextContactGroupId = 1;
      s.nextCouplingGroupId = 1;
      s.nextFaceEntryId = 1;
      s.modelName = "";
      invalidateResults(s);
      s.resultType = "Displacement (magnitude)";
      s.activeResult = "static";
      s.topOpt = { ...DEFAULT_TOPOPT_SETTINGS };
      s.liveDensity = null;
      s.stepSurface = null;
      s.interfaces = [];
      s.stepBytes = null;
      s.geometryFormat = "step";
      s.cadFaces = null;
      s.geometryHistory = [];
      s.geometryEdits = [];
      s.splitPicking = false;
      s.splitFaceIds = [];
      s.splitDraft = null;
      s.splitError = null;
      s.remeshNotice = null;
      s.meshOverlaps = [];
      s.volMesh = null;
      s.surfaceTriangles = null;
      s.surfaceFaceIds = null;
      s.midSurfaceLinks = null;
      s.shellRoutes = [];
      s.planeMesh = null;
      s.planeBasisPick = null;
      s.planeCutDraft = null;
      s.viewRepr = "surface";
      s.densityThreshold = DEFAULT_DENSITY_THRESHOLD;
      s.elementOrder = 1;
      s.largeDeformation = false;
      s.loadIncrements = DEFAULT_LOAD_INCREMENTS;
      s.generalContact = null;
      s.handCheck = null;
      s.nextProbeId = 1;
      s.probing = false;
      s.studies = [];
      s.nextStudyId = 1;
      s.resultPlots = [];
      s.shownPlotId = null;
      // The plots start afresh, so the drawn settings do.
      drawNewView(s);
      s.showReactions = false;
      s.reactionsShown = false;
      s.section = null;
      s.nextPlotId = 1;
      s.refinementStudy = null;
      s.refinementLevelShown = null;
      s.refinementInput = { ...DEFAULT_REFINEMENT_INPUT };
      s.nextMatId = 2;
      s.selectedFace = null;
      s.pendingFaces = [];
      s.pickMode = null;
      s.pickTargetGroupId = null;
      s.pickTieSide = "a";
      s.tieDraft = { a: [], b: [] };
      s.couplingDraft = null;
      s.mode = "geometry";
      s.treeSelection = addSelection("geometry");
      s.startScreen = true;
      s.stepImportError = null;
      s.activeRun = null;
      s.hasStarted = false;
      s.highlightBodyId = null;
      s.highlightInterfaceId = null;
      s.highlightTreeItem = null;
      s.hiddenBodyIds = [];
      s.hiddenBoundary = noHiddenBoundary();
    }),
});

export const useModelStore = create<ModelState>()(
  immer((...args) => ({
    ...createGeometrySlice(...args),
    ...createMaterialSlice(...args),
    ...createBoundarySlice(...args),
    ...createLoadCaseSlice(...args),
    ...createTieSlice(...args),
    ...createContactSlice(...args),
    ...createCouplingSlice(...args),
    ...createPickSlice(...args),
    ...createResultsSlice(...args),
    ...createTopOptSlice(...args),
    ...createStudySlice(...args),
    ...createRunSlice(...args),
    ...createViewSlice(...args),
    ...createAnalysisActions(...args),
  })),
);

// Expose store on window so Playwright tests can inject BCs/loads
// without requiring 3D face-picking interactions.
(window as Window & { __kofemStore?: typeof useModelStore }).__kofemStore =
  useModelStore;
