// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// View slice: transient viewport presentation settings — none of this is
// persisted in saved analyses except viewRepr.

import { EMBEDDED } from "../lib/embedded";
import type { HighlightTreeItem } from "./treeHover";
import type { AppMode, ModelState, SliceCreator } from "./modelStore";
import { editView } from "./plotView";
import { showLoadCase } from "./loadCaseSlice";
import { showPlot, studyOf, type Study, type StudyKind } from "./studySlice";
import { endPickSessionOutside } from "./pickSlice";
import type { Projection } from "../lib/projection";
import {
  AUTO_DEFORM_SCALE,
  checkDeformFactor,
  type DeformScale,
} from "../lib/deformScale";

// How load glyphs are drawn in the viewport. "resultant" shows one arrow per
// force/pressure group at the centroid of its loaded nodes (the statically
// equivalent load the user specifies). "nodal" shows the work-equivalent load
// each individual node carries — the per-node tributary share of the group total
// — which is what actually reaches the solver as a surface traction (issue #196).
export type LoadDisplay = "resultant" | "nodal";

export type ViewRepr = "geometry" | "surface" | "wireframe";
export type MeshRepr = Exclude<ViewRepr, "geometry">;

// Default density cutoff for the topology-optimization result view (KOF-233).
// Elements whose optimized density is below the threshold are hidden, so the
// user sees the emerged structure instead of a fuzzy gradient. 0.5 is the usual
// starting point — the midpoint of the SIMP [0, 1] density range.
export const DEFAULT_DENSITY_THRESHOLD = 0.5;

// Sidebar sizing (issue #339). Width is persisted so the user's preferred
// split survives reloads; the open/closed state is derived from screen size
// on startup (collapsed on small screens, expanded on desktop).
export const SIDEBAR_DEFAULT_WIDTH = 340;
export const SIDEBAR_MIN_WIDTH = 260;
export const SIDEBAR_MAX_WIDTH = 560;
// Must match the @media breakpoints in Sidebar.module.css.
export const SMALL_SCREEN_QUERY = "(max-width: 768px)";

// Model tree (left column). Groups are collapsible dividers, not selectable;
// under them sit the model objects (bodies, materials, the mesh, BC/load/tie/
// coupling groups, studies, result plots) and a "+ Add" entry. The selection
// decides what the properties panel shows.
export type TreeGroup =
  "geometry" | "materials" | "mesh" | "boundary" | "studies" | "results";

export type TreeItemKind =
  | "body"
  | "region"
  | "interface"
  | "material"
  | "mesh"
  // Mesh refinements (KOF-517), under the mesh: a face refinement's id is its
  // lowest face id (lib/faceSizes), a body refinement's the CAD solid's id.
  | "faceRefinement"
  | "bodyRefinement"
  | "bc"
  // A model with several load cases (KOF-685) lists them, with the loads of
  // the shown one under it.
  | "loadCase"
  | "load"
  | "tie"
  | "contact"
  // Contact between all bodies (KOF-613), one per model.
  | "generalContact"
  | "coupling"
  | "temperature"
  | "acceleration"
  | "study"
  | "plot"
  // A result plot's section cut, under the plot; its id is the plot's.
  | "section"
  // The support reactions of the static solve (one per model).
  | "reactions";

// The Boundary conditions rows the viewport draws, each with an eye in the
// model tree (KOF-539). A temperature draws nothing, and an interface only
// while its row is hovered.
export const DRAWN_BOUNDARY_KINDS = [
  "bc",
  "load",
  "tie",
  "contact",
  "coupling",
] as const satisfies readonly TreeItemKind[];
export type DrawnBoundaryKind = (typeof DRAWN_BOUNDARY_KINDS)[number];

export function isDrawnBoundaryKind(
  kind: TreeItemKind,
): kind is DrawnBoundaryKind {
  return (DRAWN_BOUNDARY_KINDS as readonly TreeItemKind[]).includes(kind);
}

// The group ids of each kind the user has hidden from the viewport.
export type HiddenBoundary = Record<DrawnBoundaryKind, number[]>;

export function noHiddenBoundary(): HiddenBoundary {
  return { bc: [], load: [], tie: [], contact: [], coupling: [] };
}

// The id of the one reactions output a model has.
export const REACTIONS_ITEM_ID = 1;

// The id of the one mesh a model has.
export const MESH_ITEM_ID = 1;

// The id of the one temperature change a model can have.
export const TEMPERATURE_ITEM_ID = 1;

// The id of the one weight and inertia load a model can have.
export const ACCELERATION_ITEM_ID = 1;

// The id of the one contact between all bodies a model can have.
export const GENERAL_CONTACT_ITEM_ID = 1;

// The object kinds "+ Add" under Boundary conditions can create.
export type BoundaryKind =
  | "bc"
  | "load"
  | "tie"
  | "contact"
  | "generalContact"
  | "coupling"
  | "temperature";

// What a "+ Add" entry creates: a boundary object, or under Mesh a refinement.
export type AddKind = BoundaryKind | "refinement";

export type TreeTarget =
  // created: the object was just made by its "+ Add" form, so its view opens
  // on the saved object rather than on its editor.
  | { type: "item"; kind: TreeItemKind; id: number; created?: boolean }
  // kind null: the creation form of the group, or for Boundary conditions the
  // type chooser before a type is picked.
  | { type: "add"; kind: AddKind | null };

export interface TreeSelection {
  group: TreeGroup;
  target: TreeTarget;
}

// The app mode a selection works in — mode still drives the viewport (result
// colouring, live density) and the pick handlers.
function selectionMode(
  { group, target }: TreeSelection,
  studies: Study[],
): AppMode {
  if (group === "boundary") return "constraints";
  if (group === "results") return "results";
  if (group === "studies") {
    if (target.type !== "item") return "solve";
    const study = studies.find((st) => st.id === target.id);
    return study?.kind === "topopt" ? "optimize" : "solve";
  }
  return "geometry";
}

export function itemSelection(
  group: TreeGroup,
  kind: TreeItemKind,
  id: number,
): TreeSelection {
  return { group, target: { type: "item", kind, id } };
}

// Where the panel goes once material `removedId` is removed: to the first
// material left, not to an empty new-material form (KOF-628). A material is
// removable only while another remains (materialSlice), so one always does.
export function materialLeftSelection(
  materials: readonly { id: number }[],
  removedId: number,
): TreeSelection {
  const left = materials.find((m) => m.id !== removedId);
  if (!left)
    throw new Error(`Removing material ${removedId} would leave no material`);
  return itemSelection("materials", "material", left.id);
}

export function addSelection(group: TreeGroup): TreeSelection {
  return { group, target: { type: "add", kind: null } };
}

// Mesh → + Add refinement: the new-refinement form.
export const ADD_REFINEMENT: TreeSelection = {
  group: "mesh",
  target: { type: "add", kind: "refinement" },
};

// Where a refinement's Save, Cancel and Delete return to: the mesh, or the
// new-mesh settings before there is one.
export function meshSelection(hasMesh: boolean): TreeSelection {
  return hasMesh
    ? itemSelection("mesh", "mesh", MESH_ITEM_ID)
    : addSelection("mesh");
}

// Which representation a tree group works on: the CAD geometry while shaping
// the model (bodies, Booleans, the split tool, materials), the FEM mesh from
// meshing on. Crossing between the two switches the viewport (see
// selectTreeNode); moving within one keeps whatever the user picked.
function reprContext(group: TreeGroup): "geometry" | "mesh" {
  return group === "geometry" || group === "materials" ? "geometry" : "mesh";
}

// Where the pipeline lands when it changes mode by itself (import → mesh,
// solve → results, loading an analysis): the object of that step when there
// is one, its "+ Add" otherwise.
export function modeSelection(mode: AppMode, s: ModelState): TreeSelection {
  const study = (kind: StudyKind) => {
    const found = studyOf(s.studies, kind);
    return found
      ? itemSelection("studies", "study", found.id)
      : addSelection("studies");
  };
  switch (mode) {
    case "geometry":
      return meshSelection(s.nodes.length > 0);
    case "constraints":
      return addSelection("boundary");
    case "solve":
      return study("static");
    case "optimize":
      return study("topopt");
    case "results": {
      const plot = s.resultPlots.find((p) => p.source === s.activeResult);
      return plot
        ? itemSelection("results", "plot", plot.id)
        : addSelection("results");
    }
    default:
      throw new Error(`modeSelection: no tree entry for mode "${mode}"`);
  }
}

// Make `selection` the tree selection; a result plot, or its section cut, also
// puts the plot's run, field and cut on the viewport, and the reactions put
// their own view there.
export function applyTreeSelection(
  s: ModelState,
  selection: TreeSelection,
): void {
  s.treeSelection = selection;
  // Faces or a body are picked in a refinement's panel, which starts the
  // picking; opening anything else ends it. Hiding the panel (on a phone, to
  // see the view) does not.
  s.faceSizePicking = false;
  s.faceSizePickIds = [];
  s.bodySizePicking = false;
  s.bodySizePickId = null;
  const { target } = selection;
  s.reactionsShown = target.type === "item" && target.kind === "reactions";
  // The reactions come from the static solve: show it, even when an
  // optimization's density was on view.
  if (s.reactionsShown) s.activeResult = "static";
  if (target.type === "item" && target.kind === "loadCase")
    showLoadCase(s, target.id);
  if (
    target.type !== "item" ||
    (target.kind !== "plot" && target.kind !== "section")
  )
    return;
  const plot = s.resultPlots.find((p) => p.id === target.id);
  if (plot) showPlot(s, plot);
}

const SIDEBAR_WIDTH_KEY = "kofem.sidebarWidth";

function clampSidebarWidth(w: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, w));
}

function initialSidebarWidth(): number {
  const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
  return Number.isFinite(stored) && stored > 0
    ? clampSidebarWidth(stored)
    : SIDEBAR_DEFAULT_WIDTH;
}

// The viewport projection (KOF-429) is a preference like the sidebar width,
// so it is persisted the same way.
const PROJECTION_KEY = "kofem.projection";

function initialProjection(): Projection {
  return localStorage.getItem(PROJECTION_KEY) === "orthographic"
    ? "orthographic"
    : "perspective";
}

export interface ViewSlice {
  viewRepr: ViewRepr;
  // The mesh representation last shown (surface / volume / wireframe), so a
  // trip to the geometry entries and back returns to it.
  meshRepr: MeshRepr;
  showUndeformedOverlay: boolean;
  // Whether load glyphs are drawn as a single resultant per group or as one
  // arrow per loaded node (issue #196). A transient view setting, not persisted.
  loadDisplay: LoadDisplay;
  // Deformation scale of the result view (KOF-383): the automatic factor, or a
  // manual one (1 = true scale, 0 = undeformed). Transient, not persisted. The
  // factor drawn is appliedDeformFactor (lib/deformScale, useDeformFactor).
  deformScale: DeformScale;
  fitViewTrigger: number;
  // Results → Show (KOF-495): the node to frame, by id, and a trigger like
  // fitViewTrigger, so a repeat click on the same node frames it again after
  // the user moved away. Transient.
  frameNodeId: number | null;
  frameNodeTrigger: number;
  // Perspective or orthographic projection of the viewport camera.
  projection: Projection;
  // Sidebar layout (issue #339): collapsed on small screens so the viewport
  // gets the full width, resizable on desktop.
  sidebarOpen: boolean;
  sidebarWidth: number;
  // Model-tree selection (see TreeSelection). Every write to `mode` resets it
  // (modeSelection), so a step entered by the pipeline (solve → results) never
  // keeps an object of another step open.
  treeSelection: TreeSelection;
  // The start screen (KOF-529) stands in for the panel until the user picks a
  // start or a tree entry; a model of any kind ends it (showStartScreen).
  startScreen: boolean;
  // The host's part is still to come, or being opened (awaitsHostPart).
  hostPartPending: boolean;
  // A start still downloading (the tutorial), which every start waits for.
  startOpening: string | null;

  // Body (CAD solid) presentation in the geometry view (issue #353). Both are
  // transient — not persisted. highlightBodyId is the body whose material is
  // being assigned right now: when set, every OTHER body is dimmed so the one
  // in question stands out. hiddenBodyIds are bodies toggled off via the eye
  // control and not drawn at all.
  highlightBodyId: number | null;
  hiddenBodyIds: number[];
  // Display only (KOF-539). A deleted group's id needs no cleanup: group ids
  // only grow within a model, so no new group takes it over.
  hiddenBoundary: HiddenBoundary;
  // The body-to-body interface whose row the pointer rests on (transient): its
  // shared faces are drawn on top of the geometry view, like a hovered body.
  highlightInterfaceId: number | null;
  // Any other tree row the pointer rests on whose object the view lights up
  // (transient, KOF-574).
  highlightTreeItem: HighlightTreeItem | null;

  // Density cutoff for the topology-optimization result view (KOF-233): a
  // viewport-side visibility filter, transient (not persisted), hiding every
  // element below it so the optimized shape emerges from the density field.
  densityThreshold: number;
  // Draw the density result as a smooth isosurface of the nodal field (true)
  // or as the element-wise boundary of the kept elements (false). Transient.
  densitySmooth: boolean;

  setViewRepr(v: ViewRepr): void;
  setShowUndeformedOverlay(v: boolean): void;
  setLoadDisplay(v: LoadDisplay): void;
  setDeformScale(v: DeformScale): void;
  triggerFitView(): void;
  frameNode(nodeId: number): void;
  setProjection(v: Projection): void;
  setSidebarOpen(v: boolean): void;
  setSidebarWidth(v: number): void;
  selectTreeNode(selection: TreeSelection): void;
  setStartOpening(key: string | null): void;
  endHostPart(): void;
  setHighlightBodyId(id: number | null): void;
  setHighlightInterfaceId(id: number | null): void;
  setHighlightTreeItem(item: HighlightTreeItem | null): void;
  toggleBodyVisibility(id: number): void;
  // Hide or show several CAD solids at once — the regions of one body.
  setBodiesHidden(ids: number[], hidden: boolean): void;
  setAllBodiesVisible(): void;
  toggleBoundaryVisibility(kind: DrawnBoundaryKind, id: number): void;
  setDensityThreshold(v: number): void;
  setDensitySmooth(v: boolean): void;
}

export function showStartScreen(s: {
  startScreen: boolean;
  hasStarted: boolean;
}): boolean {
  return s.startScreen && !s.hasStarted;
}

// A model on screen ends it; endHostPart ends it for a part that failed.
export function awaitsHostPart(s: {
  hostPartPending: boolean;
  hasStarted: boolean;
}): boolean {
  return s.hostPartPending && !s.hasStarted;
}

export const createViewSlice: SliceCreator<ViewSlice> = (set) => ({
  viewRepr: "surface",
  meshRepr: "surface",
  showUndeformedOverlay: true,
  loadDisplay: "resultant",
  deformScale: AUTO_DEFORM_SCALE,
  fitViewTrigger: 0,
  frameNodeId: null,
  frameNodeTrigger: 0,
  projection: initialProjection(),
  sidebarOpen: !window.matchMedia(SMALL_SCREEN_QUERY).matches,
  sidebarWidth: initialSidebarWidth(),
  treeSelection: addSelection("geometry"),
  // A host hands over the part itself.
  startScreen: !EMBEDDED,
  hostPartPending: EMBEDDED,
  startOpening: null,
  highlightBodyId: null,
  hiddenBodyIds: [],
  hiddenBoundary: noHiddenBoundary(),
  highlightInterfaceId: null,
  highlightTreeItem: null,
  densityThreshold: DEFAULT_DENSITY_THRESHOLD,
  densitySmooth: true,

  setViewRepr: (v) =>
    set((s) => {
      s.viewRepr = v;
      if (v !== "geometry") s.meshRepr = v;
    }),
  setShowUndeformedOverlay: (v) =>
    set((s) => {
      s.showUndeformedOverlay = v;
    }),
  setLoadDisplay: (v) =>
    set((s) => {
      s.loadDisplay = v;
    }),
  setDeformScale: (v) =>
    set((s) => {
      if (v.mode === "manual") checkDeformFactor(v.factor);
      editView(s, (view) => {
        view.deformScale = { ...v };
      });
    }),
  triggerFitView: () =>
    set((s) => {
      s.fitViewTrigger++;
    }),
  frameNode: (nodeId) =>
    set((s) => {
      s.frameNodeId = nodeId;
      s.frameNodeTrigger++;
    }),
  setProjection: (v) =>
    set((s) => {
      s.projection = v;
      localStorage.setItem(PROJECTION_KEY, v);
    }),
  setSidebarOpen: (v) =>
    set((s) => {
      s.sidebarOpen = v;
    }),
  setSidebarWidth: (v) =>
    set((s) => {
      s.sidebarWidth = clampSidebarWidth(v);
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(s.sidebarWidth));
    }),
  selectTreeNode: (selection) =>
    set((s) => {
      const from = reprContext(s.treeSelection.group);
      const to = reprContext(selection.group);
      if (from !== to && to === "geometry" && s.viewRepr !== "geometry") {
        s.meshRepr = s.viewRepr;
        s.viewRepr = "geometry";
      } else if (
        from !== to &&
        to === "mesh" &&
        s.viewRepr === "geometry" &&
        s.nodes.length > 0
      ) {
        s.viewRepr = s.meshRepr;
      }
      s.mode = selectionMode(selection, s.studies);
      endPickSessionOutside(s, s.mode);
      applyTreeSelection(s, selection);
      s.sidebarOpen = true;
      s.startScreen = false;
    }),
  setStartOpening: (key) =>
    set((s) => {
      s.startOpening = key;
    }),
  endHostPart: () =>
    set((s) => {
      s.hostPartPending = false;
    }),
  setHighlightBodyId: (id) =>
    set((s) => {
      s.highlightBodyId = id;
    }),
  setHighlightInterfaceId: (id) =>
    set((s) => {
      s.highlightInterfaceId = id;
    }),
  setHighlightTreeItem: (item) =>
    set((s) => {
      s.highlightTreeItem = item;
    }),
  toggleBodyVisibility: (id) =>
    set((s) => {
      s.hiddenBodyIds = s.hiddenBodyIds.includes(id)
        ? s.hiddenBodyIds.filter((b) => b !== id)
        : [...s.hiddenBodyIds, id];
    }),
  setBodiesHidden: (ids, hidden) =>
    set((s) => {
      const rest = s.hiddenBodyIds.filter((b) => !ids.includes(b));
      s.hiddenBodyIds = hidden ? [...rest, ...ids] : rest;
    }),
  setAllBodiesVisible: () =>
    set((s) => {
      s.hiddenBodyIds = [];
    }),
  toggleBoundaryVisibility: (kind, id) =>
    set((s) => {
      const ids = s.hiddenBoundary[kind];
      s.hiddenBoundary[kind] = ids.includes(id)
        ? ids.filter((g) => g !== id)
        : [...ids, id];
    }),
  setDensityThreshold: (v) =>
    set((s) => {
      s.densityThreshold = Math.min(1, Math.max(0, v));
    }),
  setDensitySmooth: (v) =>
    set((s) => {
      s.densitySmooth = v;
    }),
});
