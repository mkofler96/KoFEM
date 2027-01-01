// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { finishedOutcome } from "./topOptConvergence";
import {
  NOTHING_WAITS,
  nothingWaits,
  type WaitingConnection,
  type WaitingGroups,
} from "./waitingGroups";
import { readEdits, type GeometryEdit } from "./geometryEdits";
import { withoutExtent, type CadFaceProperties } from "./cadFaceProperties";
import type { DensityResult } from "../store/topOptSlice";
import type { SolverResult } from "../store/resultsSlice";
import type { LoadCaseResult } from "../store/loadCaseSlice";
import type { LoadCase } from "./loadCases";
import { orderedDesignElements } from "./designElements";
import { NotKofemFileError } from "./notKofemFile";
import { AVERAGING_METHODS, type AveragingMethod } from "./resultAveraging";
import type { ResultPlot } from "../store/studySlice";
import { isMaterialLaw, type MaterialLaw } from "./materialLaw";
import type { PlaneMesh } from "../store/geometrySlice";
import type { BeamBody } from "./beamBodies";
import type { PlaneIdealisation } from "./solve/planeRust";
import type { TopOptSettings } from "./solve/contracts";
import { isPlaneDiscretization } from "./planeModel";
import type { MidSurfaceLinks } from "./cadShell";
import type { ShellRoute } from "../wasm/pkg/kofem_wasm";
import { bodyAccelerationOf } from "./solve/bodyLoad";
import type {
  BodyAcceleration,
  LargeDeformation,
  TemperatureLoad,
} from "../workers/solverTypes";
import {
  DEFAULT_LOAD_INCREMENTS,
  isLoadIncrementCount,
  MAX_LOAD_INCREMENTS,
} from "./solve/largeDeformation";
import { cornerCount, SHELL_SURFACES, uniformStress } from "./stressFields";
import {
  isContactLimit,
  type ContactResult,
  type ContactStabilisation,
  type GeneralContactReport,
  type GeneralContactSetting,
} from "./contact";
import type {
  AppMode,
  ContactGroup,
  CouplingGroup,
  Element,
  ElementType,
  Material,
  NamedBcGroup,
  NamedLoadGroup,
  Node,
  Property,
  ResultType,
  StepTessellation,
  TieGroup,
  StressAggregation,
  TopOptMethod,
  TopOptObjective,
  TopOptSettingsState,
  VolMesh,
} from "../store/modelStore";
import { DEFAULT_TOPOPT_SETTINGS, RESULT_TYPES } from "../store/modelStore";
import type { FaceSize, MeshSizes } from "../store/geometrySlice";
import { parseHandCheck, type HandCheck } from "./handCheck";
import { tieMethod, type TieMethod } from "./tie";
import {
  restoreInterfaces,
  restoreMeshRemovedInterfaces,
  type BodyInterface,
} from "./interfaces";
import { downloadName } from "./downloadName";
import type { ViewRepr } from "../store/viewSlice";
import { tr } from "../i18n/useLocale";
import { fileRefusalMessages } from "../i18n/messages/fileRefusals";

// ── KoFEM analysis file format (.vtu) ─────────────────────────────────────────
//
// A single VTK XML UnstructuredGrid file (industry-standard .vtu) holding the
// complete analysis state.  The file opens directly in ParaView / VisIt /
// meshio: the FEM mesh is stored as the unstructured grid, result fields as
// PointData arrays, and node / element identity as PointData / CellData
// integer arrays.
//
//   <VTKFile type="UnstructuredGrid" ...>
//     <UnstructuredGrid>
//       <FieldData>
//         <DataArray type="UInt8" Name="KoFEM" format="binary">  ← setup JSON
//         Stress, or StressTop / StressMiddle / StressBottom (Float64 ×6 per
//                       element corner; corners in each cell's node order)
//       </FieldData>
//       <Piece NumberOfPoints=... NumberOfCells=...>
//         <Points>      Float64 ×3 node coordinates (in store order)
//         <Cells>       connectivity / offsets / VTK cell types
//         <PointData>   NodeId (Int64), Displacement (Float64 ×3, per node)
//         <CellData>    ElementId, PropertyId (Int64),
//                       VonMises (Float64, per element)
//       result arrays are present only when the analysis was solved; those of
//       a load case that is not the shown one end in _LoadCase<id>
//
// Everything ParaView has no native representation for — materials,
// properties, named BC / load groups, the tessellated STEP surface, view /
// mode state — travels as a UTF-8 JSON document in the
// "KoFEM" FieldData array.  It is a plain UInt8 DataArray (base64 "binary"
// VTK encoding: little-endian UInt32 byte count followed by the payload)
// rather than a VTK string array, because strict readers like meshio reject
// string arrays; numeric field data is ignored gracefully by every reader.
//
// The embedded JSON is versioned (`format` marker + `version`); bump
// ANALYSIS_FILE_VERSION and add a migration in parseAnalysisFile when the
// schema changes.  Derived state (flat constraint / load arrays) is NOT
// stored — it is rebuilt from the named groups on load.
//
// The writer is deterministic (fixed element order, shortest-round-trip
// number formatting, fixed JSON key order), so loading a file and re-saving
// it produces byte-identical output.  parseAnalysisFile only accepts files
// written by KoFEM (it requires the KoFEM FieldData entry) — arbitrary .vtu
// files from other tools are rejected with a clear error.

export const ANALYSIS_FILE_FORMAT = "kofem-analysis";
export const ANALYSIS_FILE_VERSION = 2;

// The subset of the model store an analysis file is built from / restored into.
export interface AnalysisState {
  modelName: string;
  mode: AppMode;
  viewRepr: ViewRepr;
  nodes: Node[];
  elements: Element[];
  materials: Material[];
  properties: Property[];
  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  tieGroups: TieGroup[];
  contactGroups: ContactGroup[];
  couplingGroups: CouplingGroup[];
  // What waits for a suppressed body to be meshed again (KOF-628).
  waitingGroups: WaitingGroups;
  // A temperature change over the model (KOF-449), or null for none.
  temperature: TemperatureLoad | null;
  // The bodies' weight and inertia, or null for none.
  acceleration: BodyAcceleration | null;
  nextBcGroupId: number;
  nextLoadGroupId: number;
  nextTieGroupId: number;
  nextContactGroupId: number;
  nextCouplingGroupId: number;
  nextFaceEntryId: number;
  nextMatId: number;
  stepSurface: StepTessellation | null;
  // Body-to-body interfaces of stepSurface (lib/interfaces); null when the
  // tessellation carries no face ids to find them by.
  interfaces: BodyInterface[] | null;
  // The interfaces the saved mesh has open (KOF-541): each body on its own
  // nodes on their faces.
  meshRemovedInterfaceIds: number[];
  volMesh: VolMesh | null;
  surfaceTriangles: [number, number, number][] | null;
  surfaceFaceIds: number[] | null;
  midSurfaceLinks: MidSurfaceLinks | null;
  shellRoutes: ShellRoute[];
  // The 2D mesh's body, plane and section edges (KOF-522); null for a 3D mesh.
  planeMesh: PlaneMesh | null;
  // The shown load case's result (KOF-685).
  result: SolverResult | null;
  // The load cases, empty for a model with one, and every case's result
  // (store/loadCaseSlice).
  loadCases: LoadCase[];
  activeLoadCaseId: number | null;
  nextLoadCaseId: number;
  loadCaseResults: LoadCaseResult[];
  resultType: ResultType;
  // Topology-optimization setup (KOF-232). Absent in files written before TO
  // existed — such a file restores the default settings.
  topOpt?: TopOptSettingsState;
  // The finished optimization (KOF-632), or null for none: its density per
  // design element (orderedDesignElements), level set per node, history,
  // convergence and the settings it ran with.
  densityResult: DensityResult | null;
  // The result plots, each with its own settings and probes (KOF-631), and
  // the one shown; null in a file written before plots were saved (KOF-632).
  resultPlots: ResultPlot[] | null;
  shownPlotId: number | null;
  // FE polynomial order of the solve (1 linear, 2 quadratic).
  elementOrder: number;
  // The Solve panel's large-deformation option and its load increments.
  largeDeformation: boolean;
  loadIncrements: number;
  // Contact between all bodies (KOF-502), or null for none.
  generalContact: GeneralContactSetting | null;
  // The closed-form check a gallery example carries (lib/handCheck), or null.
  handCheck: HandCheck | null;
  // Element sizes on selected CAD faces (KOF-394); empty for none.
  faceSizes: FaceSize[];
  // The element sizes the mesh was made with, or null when unknown.
  meshSizes: MeshSizes | null;
  // What each CAD face is and measures (KOF-632), so a group on whole CAD
  // faces shows its area once the file is opened without its STEP file;
  // null when unknown.
  cadFaces: CadFaceProperties[] | null;
  // What was done to the CAD file before its faces had these numbers.
  geometryEdits: GeometryEdit[];
}

// Setup state embedded as JSON in the "KoFEM" FieldData string array.
// `elementTypes` records the source element type of each cell so the
// round-trip preserves it independently of the VTK cell-type number; the
// mesh itself lives in the native VTU sections.
interface KofemFieldData {
  format: typeof ANALYSIS_FILE_FORMAT;
  version: typeof ANALYSIS_FILE_VERSION;
  modelName: string;
  mode: AppMode;
  // "volume": a view files written before KOF-429 may hold (savedViewRepr).
  viewRepr: ViewRepr | "volume";
  resultType: ResultType;
  elementTypes: ElementType[];
  materials: FileMaterial[];
  properties: Property[];
  bcGroups: NamedBcGroup[];
  loadGroups: NamedLoadGroup[];
  // Tie (connector) conditions. Absent in files written before connections
  // became a named model object — such a file simply has no ties. A tie's
  // `method` is absent in files written before the constraint tie existed.
  tieGroups?: (Omit<TieGroup, "method"> & { method?: TieMethod })[];
  // Contacts (KOF-485). Absent in files written before contact existed —
  // such a file simply has none.
  contactGroups?: SavedContactGroup[];
  // What the solve found at the contacts (KOF-485), with a result that has
  // one: per slave node, as in ContactResult.
  contactResult?: SavedContactResult;
  // Surface-to-point couplings. Absent in files written before couplings
  // existed — such a file simply has none. The reference points themselves need
  // no separate entry: they are nodes, and travel in the VTU point list.
  couplingGroups?: CouplingGroup[];
  // What waits for a suppressed body (KOF-628). Absent when nothing waits,
  // and in files written before anything could.
  waitingGroups?: SavedWaitingGroups;
  // A temperature change (KOF-449). Absent in files written before it
  // existed — such a file has none.
  temperature?: TemperatureLoad | null;
  // The bodies' weight and inertia. Absent in files written before them.
  acceleration?: BodyAcceleration | null;
  nextBcGroupId: number;
  nextLoadGroupId: number;
  nextTieGroupId?: number;
  nextContactGroupId?: number;
  nextCouplingGroupId?: number;
  nextFaceEntryId: number;
  nextMatId: number;
  stepSurface: StepTessellation | null;
  // The body-to-body interfaces, their types and the names the user gave
  // them (KOF-627; absent, an interface is named by its bodies). Written only
  // when the geometry has some, so single-body files are unchanged; absent in files
  // written before interfaces existed (all bonded, as re-detection yields).
  // Validated against the interfaces re-detected from stepSurface on load.
  interfaces?: BodyInterface[];
  // The interfaces the saved mesh has open (KOF-541). Written only when there
  // are some; absent in files written before interfaces could be removed,
  // whose meshes join every interface.
  meshRemovedInterfaceIds?: number[];
  volMesh: VolMesh | null;
  surfaceTriangles: [number, number, number][] | null;
  surfaceFaceIds: number[] | null;
  // A Shell body's CAD mid-surface links and the Shell bodies' routes
  // (KOF-498). Written only when there are some; absent in files written
  // before, whose shells came from the mesh-based path.
  midSurfaceLinks?: MidSurfaceLinks;
  shellRoutes?: ShellRoute[];
  // A 2D model's mesh (KOF-522), and the idealisation of its out-of-plane
  // result, whose values travel as the "OutOfPlane" field data. Written only
  // for a 2D model, so files without one are unchanged.
  planeMesh?: PlaneMesh;
  planeResult?: SavedResultParts["planeResult"];
  // Topology-optimization setup. Absent in files written before TO existed.
  topOpt?: TopOptSettingsState;
  // A finished optimization (KOF-632), its density (and level set) in the
  // "Density" (and "LevelSet") field data. Written only with one, so files
  // without it are unchanged.
  topOptRun?: SavedTopOptRun;
  // The result plots of the runs the file holds (KOF-632), and the one shown.
  // Written only with a plot, so files without results are unchanged.
  resultPlots?: ResultPlot[];
  shownPlotId?: number;
  // Written only for a model with several load cases (KOF-685), whose loads
  // then name the cases they act in, so files of one case are unchanged.
  loadCases?: SavedLoadCases;
  // Absent in files written before the order was saved; they were solved with
  // whatever order the session had, and reopen linear (the app's default).
  elementOrder?: number;
  // Written only while on (KOF-486), so files without it are unchanged; such
  // a file reopens with the option off and the default increments.
  largeDeformation?: LargeDeformation;
  // Written only while on (KOF-502), so files without it are unchanged.
  generalContact?: SavedGeneralContact;
  // Only gallery examples carry one.
  handCheck?: HandCheck;
  // Written only when there are some (KOF-394), so files without face sizes
  // are unchanged.
  faceSizes?: FaceSize[];
  // Written only with CAD geometry, so files without it are unchanged
  // (KOF-632).
  cadFaces?: CadFaceProperties[];
  // Written only when known: absent in files written before the sizes were
  // saved, and for a mesh whose sizes the session did not know.
  meshSizes?: MeshSizes;
  // Written only for a geometry that was edited, so files without edits are
  // unchanged. Absent too in files saved before: the CAD file then opens as
  // it is.
  geometryEdits?: GeometryEdit[];
}

// ── VTK cell types (vtkCellType.h) ────────────────────────────────────────────

function vtkCellType(type: ElementType, nNodes: number): number {
  switch (type) {
    case "CTETRA":
      return nNodes === 10 ? 24 : 10; // VTK_(QUADRATIC_)TETRA
    case "CHEXA":
      return nNodes === 20 ? 25 : 12; // VTK_(QUADRATIC_)HEXAHEDRON
    case "CTRIA3":
      return 5; // VTK_TRIANGLE — 3-node Kirchhoff shell facet
    case "CPLANE3":
      return 5; // VTK_TRIANGLE — 3-node triangle of a 2D model
    case "CBEAM":
      return 3; // VTK_LINE — 2-node beam element on a Beam body's axis
    default:
      throw new Error(
        `Cannot serialize analysis: unknown element type "${type}"`,
      );
  }
}

// ── base64 helpers (browser + node/bun) ───────────────────────────────────────

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// VTK "binary" DataArray encoding: base64 of a little-endian UInt32 byte
// count followed by the raw payload (header_type="UInt32").
function encodeVtkBinary(text: string): { b64: string; byteLength: number } {
  const data = new TextEncoder().encode(text);
  const bytes = new Uint8Array(4 + data.length);
  new DataView(bytes.buffer).setUint32(0, data.length, true);
  bytes.set(data, 4);
  return { b64: bytesToBase64(bytes), byteLength: data.length };
}

function decodeVtkBinary(b64: string): string {
  const bytes = base64ToBytes(b64);
  if (bytes.length < 4)
    throw new NotKofemFileError(tr(fileRefusalMessages).payloadTooShort);
  const len = new DataView(bytes.buffer).getUint32(0, true);
  if (4 + len > bytes.length)
    throw new NotKofemFileError(
      tr(fileRefusalMessages).payloadHeader(len, bytes.length - 4),
    );
  return new TextDecoder().decode(bytes.subarray(4, 4 + len));
}

// ── Serialization ─────────────────────────────────────────────────────────────

function joinTuples(values: ArrayLike<number>, stride: number): string {
  const lines: string[] = [];
  for (let i = 0; i < values.length; i += stride) {
    const parts: string[] = [];
    for (let j = 0; j < stride && i + j < values.length; j++)
      parts.push(String(values[i + j]));
    lines.push(parts.join(" "));
  }
  return lines.join("\n");
}

function dataArray(
  type: string,
  name: string,
  body: string,
  components?: number,
): string {
  const comp =
    components !== undefined ? ` NumberOfComponents="${components}"` : "";
  return `<DataArray type="${type}" Name="${name}"${comp} format="ascii">\n${body}\n</DataArray>`;
}

// The plots of the runs the file holds, and the one shown. A refinement
// study is not saved (its meshes are gone once the model is re-meshed), so
// neither are its plots.
function savedPlots(
  state: AnalysisState,
): Pick<KofemFieldData, "resultPlots" | "shownPlotId"> {
  const plots = (state.resultPlots ?? []).filter((plot) =>
    plot.source === "static"
      ? state.result !== null
      : plot.source === "density" && state.densityResult !== null,
  );
  if (plots.length === 0) return {};
  const shown = plots.some((plot) => plot.id === state.shownPlotId)
    ? { shownPlotId: state.shownPlotId as number }
    : {};
  return { resultPlots: plots, ...shown };
}

// A finished optimization as the file's JSON holds it; the fields travel as
// field data.
interface SavedTopOptRun {
  converged: boolean;
  iterations: number;
  // Written only for a cancelled design (KOF-629), so a file without one, or
  // from before, reads as a run that ended by itself.
  cancelled?: true;
  history: DensityResult["history"];
  run?: DensityResult["run"];
  levelSet: boolean;
  // What the run measured of its design; absent in files from before KOF-671.
  loadPathBroken?: boolean;
  lengthScale?: number;
  fullCompliance?: number;
}

// The fields a finished design and the file both hold under the same name.
const measuredOfDesign = ({
  loadPathBroken,
  lengthScale,
  fullCompliance,
}: Pick<
  DensityResult,
  "loadPathBroken" | "lengthScale" | "fullCompliance"
>) => ({
  ...(loadPathBroken === undefined ? {} : { loadPathBroken }),
  ...(lengthScale === undefined ? {} : { lengthScale }),
  ...(fullCompliance === undefined ? {} : { fullCompliance }),
});

function savedTopOptRun(result: DensityResult): SavedTopOptRun {
  return {
    converged: result.outcome === "converged",
    iterations: result.iterations,
    ...(result.outcome === "cancelled" ? { cancelled: true } : {}),
    history: result.history,
    ...(result.run ? { run: result.run } : {}),
    levelSet: result.levelSet !== undefined,
    ...measuredOfDesign(result),
  };
}

// A contact result as the file's JSON holds it: plain arrays.
interface SavedContactResult {
  nodeIds: number[];
  pressure: number[];
  gap: number[];
  closed: number[];
  area: number[];
  contactIndex: number[];
  // 3 per node.
  normal: number[];
  force: number;
  iterations: number;
  // What contact between all bodies found (KOF-502); written only with it,
  // so a result without it saves as before.
  general?: GeneralContactReport;
  // What the springs stabilising a body only contact holds carried of its
  // load (KOF-597); written only where they carried any.
  stabilisation?: ContactStabilisation;
}

function savedContactResult(contact: ContactResult): SavedContactResult {
  return {
    nodeIds: contact.nodeIds,
    pressure: Array.from(contact.pressure),
    gap: Array.from(contact.gap),
    closed: Array.from(contact.closed),
    area: Array.from(contact.area),
    contactIndex: Array.from(contact.contactIndex),
    normal: Array.from(contact.normal),
    force: contact.force,
    iterations: contact.iterations,
    ...(contact.general ? { general: contact.general } : {}),
    ...(contact.stabilisation ? { stabilisation: contact.stabilisation } : {}),
  };
}

// A saved stabilisation, checked: a node of the mesh, and a share within a
// limit that is a fraction of the load.
function restoredStabilisation(
  saved: unknown,
  nodeIds: Set<number>,
): ContactStabilisation {
  const held = saved as Partial<ContactStabilisation> | null;
  const fraction = (value: unknown) =>
    typeof value === "number" && value >= 0 && value <= 1;
  if (
    typeof held !== "object" ||
    held === null ||
    typeof held.nodeId !== "number" ||
    !nodeIds.has(held.nodeId) ||
    !fraction(held.share) ||
    !fraction(held.limit) ||
    (held.share as number) > (held.limit as number)
  )
    throw new Error(tr(fileRefusalMessages).contactStabilisation);
  return held as ContactStabilisation;
}

// A saved general contact report, checked: its counts are whole numbers, its
// lengths finite and its node ids in the mesh.
function restoredGeneralReport(
  saved: unknown,
  nodeIds: Set<number>,
): GeneralContactReport {
  const refuse = tr(fileRefusalMessages);
  const report = saved as Partial<GeneralContactReport> | null;
  const whole = (value: unknown) => Number.isInteger(value);
  const finite = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value);
  const known = (id: unknown) => typeof id === "number" && nodeIds.has(id);
  const valid =
    typeof report === "object" &&
    report !== null &&
    finite(report.limit) &&
    whole(report.interfaces) &&
    whole(report.touchingInterfaces) &&
    whole(report.candidatePairs) &&
    whole(report.leftOut) &&
    whole(report.rounds) &&
    Array.isArray(report.overlaps) &&
    report.overlaps.every(
      (overlap) =>
        Array.isArray(overlap.nodeIds) &&
        overlap.nodeIds.length === 2 &&
        overlap.nodeIds.every(known) &&
        finite(overlap.depth),
    ) &&
    Array.isArray(report.narrowGaps) &&
    report.narrowGaps.every(
      (narrow) =>
        known(narrow.nodeId) &&
        Array.isArray(narrow.point) &&
        narrow.point.length === 3 &&
        narrow.point.every(finite) &&
        finite(narrow.width) &&
        finite(narrow.elementSize),
    );
  if (!valid) throw new Error(refuse.contactGeneral);
  return report as GeneralContactReport;
}

function restoredContactResult(
  saved: SavedContactResult,
  nodeIds: Set<number>,
): ContactResult {
  const refuse = tr(fileRefusalMessages);
  if (typeof saved !== "object" || saved === null)
    throw new Error(refuse.contactNotObject);
  const lists = [
    "nodeIds",
    "pressure",
    "gap",
    "closed",
    "area",
    "contactIndex",
    "normal",
  ] as const;
  for (const name of lists)
    if (
      !Array.isArray(saved[name]) ||
      !saved[name].every((value) => Number.isFinite(value))
    )
      throw new Error(refuse.contactNoList(name));
  const count = saved.nodeIds.length;
  for (const name of lists)
    if (name !== "normal" && saved[name].length !== count)
      throw new Error(refuse.contactLength(saved[name].length, name, count));
  if (saved.normal.length !== 3 * count)
    throw new Error(
      refuse.contactLength(saved.normal.length, "normal components", count),
    );
  const unknown = saved.nodeIds.find((id) => !nodeIds.has(id));
  if (unknown !== undefined)
    throw new Error(refuse.contactUnknownNode(unknown));
  if (saved.closed.some((closed) => closed !== 0 && closed !== 1))
    throw new Error(refuse.contactClosed);
  if (
    !saved.contactIndex.every((index) => Number.isInteger(index) && index >= 0)
  )
    throw new Error(refuse.contactIndex);
  if (!Number.isFinite(saved.force) || !Number.isInteger(saved.iterations))
    throw new Error(refuse.contactNoForce);
  return {
    nodeIds: saved.nodeIds,
    pressure: Float64Array.from(saved.pressure),
    gap: Float64Array.from(saved.gap),
    closed: Uint8Array.from(saved.closed),
    area: Float64Array.from(saved.area),
    contactIndex: Uint32Array.from(saved.contactIndex),
    normal: Float64Array.from(saved.normal),
    force: saved.force,
    iterations: saved.iterations,
    general:
      saved.general === undefined
        ? null
        : restoredGeneralReport(saved.general, nodeIds),
    stabilisation:
      saved.stabilisation === undefined
        ? null
        : restoredStabilisation(saved.stabilisation, nodeIds),
  };
}

type SavedResult = NonNullable<AnalysisState["result"]>;

const cornersOf = (elements: Element[]): number =>
  elements.reduce((n, el) => n + cornerCount(el), 0);

// The arrays a load case's result is written in. The shown case's have their
// plain names, which other tools and files of one case read; another case's
// end in its id.
const caseSuffix = (id: number): string => `_LoadCase${id}`;

interface ResultArrays {
  pointData: string[];
  cellData: string[];
  stress: string[];
  plane: string[];
}

function resultArrays(
  result: SavedResult,
  nodes: Node[],
  elements: Element[],
  suffix: string,
): ResultArrays {
  if (result.displacements.length !== 3 * nodes.length)
    throw new Error(
      `Cannot save analysis: displacement field has ${result.displacements.length} values but the mesh has ${nodes.length} nodes (expected ${3 * nodes.length})`,
    );
  if (result.vonMises && result.vonMises.length !== elements.length)
    throw new Error(
      `Cannot save analysis: von Mises field has ${result.vonMises.length} values but the mesh has ${elements.length} elements (von Mises is stored per element)`,
    );
  const corners = cornersOf(elements);
  if (result.plane && result.plane.outOfPlane.length !== corners)
    throw new Error(
      `Cannot save analysis: the out-of-plane result has ${result.plane.outOfPlane.length} values but the mesh's elements have ${corners} corners (expected one per corner)`,
    );
  if (result.stress)
    for (const surface of SHELL_SURFACES)
      if (result.stress[surface].length !== 6 * corners)
        throw new Error(
          `Cannot save analysis: the ${surface} stress tensors have ${result.stress[surface].length} values but the mesh's elements have ${corners} corners (expected six per corner)`,
        );

  const tuples = (name: string, values: Float64Array, size: number): string =>
    dataArray(
      "Float64",
      `${name}${suffix}`,
      joinTuples(values, size),
      size === 1 ? undefined : size,
    );
  // One tensor per element corner (σxx σyy σzz τxy τyz τzx): field data, as a
  // value per corner is no cell array. A model with shells keeps each surface;
  // one without holds the same tensors on all three.
  const stress: string[] = [];
  if (result.stress) {
    const { top, middle, bottom } = result.stress;
    if (top === middle && middle === bottom)
      stress.push(tuples("Stress", top, 6));
    else
      stress.push(
        tuples("StressTop", top, 6),
        tuples("StressMiddle", middle, 6),
        tuples("StressBottom", bottom, 6),
      );
  }
  return {
    pointData: [
      tuples("Displacement", result.displacements, 3),
      ...(result.rotations ? [tuples("Rotation", result.rotations, 3)] : []),
    ],
    cellData: result.vonMises ? [tuples("VonMises", result.vonMises, 1)] : [],
    stress,
    // σzz or εzz per triangle corner of a 2D result.
    plane: result.plane
      ? [tuples("OutOfPlane", result.plane.outOfPlane, 1)]
      : [],
  };
}

// What of a result travels in the JSON beside its arrays.
interface SavedResultParts {
  planeResult?: { idealisation: PlaneIdealisation };
  contactResult?: SavedContactResult;
}

// The load cases of a model with several (KOF-685): the shown one's result is
// the file's result, the other solved cases' follow in arrays of their own.
interface SavedLoadCases {
  cases: LoadCase[];
  shown: number;
  next: number;
  otherResults: ({ id: number } & SavedResultParts)[];
}

const otherCaseResults = (state: AnalysisState): LoadCaseResult[] =>
  state.loadCaseResults.filter((r) => r.loadCaseId !== state.activeLoadCaseId);

function savedLoadCases(
  state: AnalysisState,
): Pick<KofemFieldData, "loadCases"> {
  if (state.activeLoadCaseId === null) return {};
  return {
    loadCases: {
      cases: state.loadCases,
      shown: state.activeLoadCaseId,
      next: state.nextLoadCaseId,
      otherResults: otherCaseResults(state).map(({ loadCaseId, result }) => ({
        id: loadCaseId,
        ...(result.plane
          ? { planeResult: { idealisation: result.plane.idealisation } }
          : {}),
        ...(result.contact
          ? { contactResult: savedContactResult(result.contact) }
          : {}),
      })),
    },
  };
}

export function serializeAnalysis(state: AnalysisState): string {
  const { nodes, elements, result } = state;
  const shown = result ? resultArrays(result, nodes, elements, "") : null;
  const others = otherCaseResults(state).map((solved) =>
    resultArrays(solved.result, nodes, elements, caseSuffix(solved.loadCaseId)),
  );

  const idToIndex = new Map(nodes.map((n, i) => [n.id, i]));
  const connectivity: string[] = [];
  const offsets: number[] = [];
  const types: number[] = [];
  let offset = 0;
  for (const el of elements) {
    const idxs = el.nodeIds.map((id) => {
      const idx = idToIndex.get(id);
      if (idx === undefined)
        throw new Error(
          `Cannot save analysis: element ${el.id} references unknown node ${id}`,
        );
      return idx;
    });
    connectivity.push(idxs.join(" "));
    offset += el.nodeIds.length;
    offsets.push(offset);
    types.push(vtkCellType(el.type, el.nodeIds.length));
  }

  const meta: KofemFieldData = {
    format: ANALYSIS_FILE_FORMAT,
    version: ANALYSIS_FILE_VERSION,
    modelName: state.modelName,
    mode: state.mode,
    viewRepr: state.viewRepr,
    resultType: state.resultType,
    elementTypes: elements.map((el) => el.type),
    materials: state.materials.map(fileMaterial),
    properties: state.properties,
    bcGroups: state.bcGroups,
    loadGroups: state.loadGroups,
    tieGroups: state.tieGroups,
    couplingGroups: state.couplingGroups,
    temperature: state.temperature,
    ...(state.acceleration ? { acceleration: state.acceleration } : {}),
    nextBcGroupId: state.nextBcGroupId,
    nextLoadGroupId: state.nextLoadGroupId,
    nextTieGroupId: state.nextTieGroupId,
    nextCouplingGroupId: state.nextCouplingGroupId,
    nextFaceEntryId: state.nextFaceEntryId,
    nextMatId: state.nextMatId,
    stepSurface: state.stepSurface,
    ...(state.interfaces && state.interfaces.length > 0
      ? { interfaces: state.interfaces }
      : {}),
    ...(state.meshRemovedInterfaceIds.length > 0
      ? { meshRemovedInterfaceIds: state.meshRemovedInterfaceIds }
      : {}),
    volMesh: state.volMesh,
    surfaceTriangles: state.surfaceTriangles,
    surfaceFaceIds: state.surfaceFaceIds,
    ...(state.midSurfaceLinks
      ? { midSurfaceLinks: state.midSurfaceLinks }
      : {}),
    ...(state.shellRoutes.length > 0 ? { shellRoutes: state.shellRoutes } : {}),
    ...(state.planeMesh ? { planeMesh: state.planeMesh } : {}),
    ...(result?.plane
      ? { planeResult: { idealisation: result.plane.idealisation } }
      : {}),
    topOpt: state.topOpt,
    elementOrder: state.elementOrder,
    ...(state.largeDeformation
      ? { largeDeformation: { increments: state.loadIncrements } }
      : {}),
    ...(state.generalContact
      ? { generalContact: savedGeneralContact(state.generalContact) }
      : {}),
    ...(state.handCheck ? { handCheck: state.handCheck } : {}),
    ...(nothingWaits(state.waitingGroups)
      ? {}
      : {
          waitingGroups: {
            ...state.waitingGroups,
            contacts: state.waitingGroups.contacts.map(({ at, group }) => ({
              at,
              group: savedContactGroup(group),
            })),
          },
        }),
    // A model that never had a contact saves as it did before contact
    // existed (KOF-485).
    ...(state.contactGroups.length > 0 || state.nextContactGroupId > 1
      ? {
          contactGroups: state.contactGroups.map(savedContactGroup),
          nextContactGroupId: state.nextContactGroupId,
        }
      : {}),
    ...(result?.contact
      ? { contactResult: savedContactResult(result.contact) }
      : {}),
    ...(state.faceSizes.length > 0 ? { faceSizes: state.faceSizes } : {}),
    ...(state.meshSizes ? { meshSizes: state.meshSizes } : {}),
    ...(state.cadFaces ? { cadFaces: state.cadFaces.map(withoutExtent) } : {}),
    ...(state.geometryEdits.length > 0
      ? { geometryEdits: state.geometryEdits }
      : {}),
    ...(state.densityResult
      ? { topOptRun: savedTopOptRun(state.densityResult) }
      : {}),
    ...savedPlots(state),
    ...savedLoadCases(state),
  };

  const pointData: string[] = [
    dataArray("Int64", "NodeId", nodes.map((n) => n.id).join(" ")),
    ...(shown ? shown.pointData : []),
    ...others.flatMap((other) => other.pointData),
  ];
  const cellData = [
    dataArray("Int64", "ElementId", elements.map((el) => el.id).join(" ")),
    dataArray(
      "Int64",
      "PropertyId",
      elements.map((el) => el.propertyId).join(" "),
    ),
    ...(shown ? shown.cellData : []),
    ...others.flatMap((other) => other.cellData),
  ];
  const fieldData: string[] = shown ? [...shown.stress] : [];
  // A finished optimization: one density per design element, in the order
  // the optimizer takes them, and its level set per node.
  if (state.densityResult) {
    fieldData.push(
      dataArray(
        "Float64",
        "Density",
        joinTuples(state.densityResult.density, 1),
      ),
    );
    if (state.densityResult.levelSet)
      fieldData.push(
        dataArray(
          "Float64",
          "LevelSet",
          joinTuples(state.densityResult.levelSet, 1),
        ),
      );
  }
  fieldData.push(
    ...(shown ? shown.plane : []),
    ...others.flatMap((other) => [...other.stress, ...other.plane]),
  );

  const points = nodes.map((n) => `${n.x} ${n.y} ${n.z}`).join("\n");
  const encodedMeta = encodeVtkBinary(JSON.stringify(meta));

  return [
    `<?xml version="1.0"?>`,
    `<VTKFile type="UnstructuredGrid" version="1.0" byte_order="LittleEndian" header_type="UInt32">`,
    `<UnstructuredGrid>`,
    `<FieldData>`,
    `<DataArray type="UInt8" Name="KoFEM" NumberOfTuples="${encodedMeta.byteLength}" format="binary">`,
    encodedMeta.b64,
    `</DataArray>`,
    ...fieldData,
    `</FieldData>`,
    `<Piece NumberOfPoints="${nodes.length}" NumberOfCells="${elements.length}">`,
    `<Points>`,
    dataArray("Float64", "Points", points, 3),
    `</Points>`,
    `<Cells>`,
    dataArray("Int64", "connectivity", connectivity.join("\n")),
    dataArray("Int64", "offsets", offsets.join(" ")),
    dataArray("UInt8", "types", types.join(" ")),
    `</Cells>`,
    `<PointData>`,
    ...pointData,
    `</PointData>`,
    `<CellData>`,
    ...cellData,
    `</CellData>`,
    `</Piece>`,
    `</UnstructuredGrid>`,
    `</VTKFile>`,
    ``,
  ].join("\n");
}

export function analysisFileName(modelName: string): string {
  return downloadName(modelName, "", "vtu");
}

// ── Parsing ───────────────────────────────────────────────────────────────────

const APP_MODES: AppMode[] = [
  "geometry",
  "constraints",
  "solve",
  "optimize",
  "results",
];
const TOPOPT_OBJECTIVES: TopOptObjective[] = ["min_compliance", "min_volume"];
const TOPOPT_METHODS: TopOptMethod[] = ["simp", "level_set"];
const TOPOPT_NUMERIC_FIELDS: (keyof TopOptSettingsState)[] = [
  "volumeFraction",
  "complianceLimit",
  "penalty",
  "filterRadius",
  "moveLimit",
  "maxIterations",
  "tolerance",
];
// The max-stress settings (KOF-236) postdate the first TO settings blocks, so a
// file may lack all of them; they are then filled from the defaults (stress
// constraint off). A file that carries any of them must carry all, well-typed.
const TOPOPT_STRESS_FIELDS = [
  "stressConstraint",
  "maxStress",
  "stressAggregation",
  "stressP",
] as const;
const STRESS_AGGREGATIONS: StressAggregation[] = ["pnorm", "ks"];
const VIEW_REPRS = ["geometry", "surface", "volume", "wireframe"] as const;

// The Volume view drew every element edge under an opaque surface, so it
// looked the same as the Surface view; it was retired (KOF-429) and a file
// saved in it opens in the Surface view.
function savedViewRepr(saved: KofemFieldData["viewRepr"]): ViewRepr {
  return saved === "volume" ? "surface" : saved;
}
const ELEMENT_TYPES: ElementType[] = [
  "CTETRA",
  "CHEXA",
  "CTRIA3",
  "CPLANE3",
  "CBEAM",
];

function dataArrayContent(xml: string, name: string): string {
  const match = xml.match(
    new RegExp(`<DataArray[^>]*Name="${name}"[^>]*>([\\s\\S]*?)</DataArray>`),
  );
  if (!match) throw new Error(tr(fileRefusalMessages).missingDataArray(name));
  return match[1].trim();
}

function parseNumbers(text: string, context: string): number[] {
  if (!text) return [];
  return text.split(/\s+/).map((token) => {
    const value = Number(token);
    if (Number.isNaN(value) && token !== "NaN")
      throw new Error(tr(fileRefusalMessages).nonNumeric(token, context));
    return value;
  });
}

function expectLength(actual: number, expected: number, context: string): void {
  if (actual !== expected)
    throw new Error(
      tr(fileRefusalMessages).wrongLength(context, actual, expected),
    );
}

const isPositiveId = (v: unknown): boolean =>
  typeof v === "number" && Number.isInteger(v) && v > 0;
const isPositive = (v: unknown): boolean =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

function isSizeTable(v: unknown): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.entries(v).every(
      ([id, size]) => isPositiveId(Number(id)) && isPositive(size),
    )
  );
}

// Face sizes as the store holds them: faces by id, each entry's size as typed.
function checkFaceSizes(value: unknown): void {
  const valid =
    Array.isArray(value) &&
    value.every(
      (e: unknown) =>
        typeof e === "object" &&
        e !== null &&
        Array.isArray((e as FaceSize).faceIds) &&
        (e as FaceSize).faceIds.length > 0 &&
        (e as FaceSize).faceIds.every(isPositiveId) &&
        typeof (e as FaceSize).size === "string",
    );
  if (!valid) throw new Error(tr(fileRefusalMessages).faceSizes);
}

function checkLargeDeformation(value: unknown): void {
  const increments =
    typeof value === "object" && value !== null
      ? (value as Partial<LargeDeformation>).increments
      : undefined;
  if (typeof increments !== "number" || !isLoadIncrementCount(increments))
    throw new Error(
      tr(fileRefusalMessages).largeDeformation(MAX_LOAD_INCREMENTS),
    );
}

function checkGeneralContact(value: unknown): void {
  const setting =
    typeof value === "object" && value !== null && "limit" in value
      ? (value as { limit: unknown; sliding?: unknown })
      : undefined;
  const limit = setting?.limit;
  const valid =
    (limit === null || (typeof limit === "number" && isContactLimit(limit))) &&
    validSliding(setting);
  if (!valid) throw new Error(tr(fileRefusalMessages).generalContact);
}

// A sliding written is "finite": small sliding is written as none.
function validSliding(holder: object | undefined): boolean {
  return (
    holder !== undefined &&
    (!("sliding" in holder) ||
      (holder as { sliding: unknown }).sliding === "finite")
  );
}

function checkContactSliding(contacts: unknown[]): void {
  contacts.forEach((contact, index) => {
    if (
      typeof contact !== "object" ||
      contact === null ||
      !validSliding(contact)
    )
      throw new Error(tr(fileRefusalMessages).contactSliding(index + 1));
  });
}

// How far a contact may slide, as the file holds it: "finite", or absent for
// small sliding, which every file written before the option holds (KOF-613).
interface SavedSliding {
  sliding?: "finite";
}

type SavedContactGroup = Omit<ContactGroup, "finiteSliding"> & SavedSliding;

type SavedGeneralContact = Omit<GeneralContactSetting, "finiteSliding"> &
  SavedSliding;

function savedSliding(finite: boolean): SavedSliding {
  return finite ? { sliding: "finite" } : {};
}

function savedContactGroup({
  finiteSliding,
  ...group
}: ContactGroup): SavedContactGroup {
  return { ...group, ...savedSliding(finiteSliding) };
}

function savedGeneralContact({
  finiteSliding,
  ...setting
}: GeneralContactSetting): SavedGeneralContact {
  return { ...setting, ...savedSliding(finiteSliding) };
}

type SavedWaitingGroups = Omit<WaitingGroups, "contacts" | "ties"> & {
  ties: WaitingConnection<Omit<TieGroup, "method"> & { method?: TieMethod }>[];
  contacts: WaitingConnection<SavedContactGroup>[];
};

function waitingGroupsOf(saved: SavedWaitingGroups | undefined): WaitingGroups {
  if (saved === undefined) return NOTHING_WAITS;
  const refuse = tr(fileRefusalMessages);
  for (const key of [
    "bcEntries",
    "loadEntries",
    "ties",
    "contacts",
    "couplings",
  ] as const)
    if (!Array.isArray(saved[key]))
      throw new Error(
        refuse.notArray(`waitingGroups.${key}`, typeof saved[key]),
      );
  return {
    ...saved,
    ties: saved.ties.map(({ at, group }) => ({
      at,
      group: { ...group, method: tieMethod(group) },
    })),
    contacts: saved.contacts.map(({ at, group }) => ({
      at,
      group: contactGroup(group),
    })),
  };
}

function contactGroup({ sliding, ...group }: SavedContactGroup): ContactGroup {
  return { ...group, finiteSliding: sliding === "finite" };
}

function generalContact({
  sliding,
  ...setting
}: SavedGeneralContact): GeneralContactSetting {
  return { ...setting, finiteSliding: sliding === "finite" };
}

// A material's yield strength (KOF-496) is optional, but one given is a
// positive number of MPa.
function checkYieldStrengths(materials: Record<string, unknown>[]): void {
  for (const material of materials)
    if (
      material.yieldStrength !== undefined &&
      !isPositive(material.yieldStrength)
    )
      throw new Error(
        tr(fileRefusalMessages).yieldStrength(
          String(material.id),
          JSON.stringify(material.yieldStrength),
        ),
      );
}

// A material as a file holds it: the law (KOF-503) only when it is not
// linear elastic, so a file of linear-elastic materials is the same as before
// laws existed.
type FileMaterial = Omit<Material, "law"> & {
  law?: Exclude<MaterialLaw, "linearElastic">;
};

function fileMaterial({ law, ...material }: Material): FileMaterial {
  return law === "linearElastic" ? material : { ...material, law };
}

function modelMaterial(material: FileMaterial): Material {
  if (material.law === undefined) return { ...material, law: "linearElastic" };
  return { ...material, law: material.law };
}

// A material's law (KOF-503) is written only when it is not linear elastic,
// so a file of linear-elastic materials reads and saves as it did before laws
// existed. Absent means linear elastic; anything else must be a law KoFEM
// knows, other than the one that is never written.
function checkMaterialLaws(materials: Record<string, unknown>[]): void {
  for (const material of materials)
    if (
      material.law !== undefined &&
      (material.law === "linearElastic" || !isMaterialLaw(material.law))
    )
      throw new Error(
        tr(fileRefusalMessages).materialLaw(
          String(material.id),
          JSON.stringify(material.law),
        ),
      );
}

function checkMeshSizes(value: unknown): void {
  const sizes = value as Partial<MeshSizes> | null;
  const valid =
    typeof sizes === "object" &&
    sizes !== null &&
    isPositive(sizes.max) &&
    typeof sizes.min === "number" &&
    sizes.min >= 0 &&
    isSizeTable(sizes.regions) &&
    isSizeTable(sizes.faces);
  if (!valid) throw new Error(tr(fileRefusalMessages).meshSizes);
}

const isVec3 = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((c) => typeof c === "number" && Number.isFinite(c));

const isMeasure = (v: unknown): boolean =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

// One CAD face as cadFaceProperties decodes it: its kind and area, and the
// direction and radius its kind has.
function isCadFace(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const face = value as Record<string, unknown>;
  if (!isMeasure(face.area)) return false;
  if (face.kind === "plane") return isVec3(face.normal);
  if (face.kind === "cylinder")
    return isVec3(face.axis) && isPositive(face.radius);
  if (face.kind === "cone") return isVec3(face.axis);
  return face.kind === "other";
}

const isHistoryEntry = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  ["it", "objective", "compliance", "volume", "max_change"].every(
    (key) => typeof (value as Record<string, unknown>)[key] === "number",
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function isProbe(value: unknown): boolean {
  if (!isRecord(value) || !isPositiveId(value.id) || !isVec3(value.point))
    return false;
  if (value.cadFaceId !== undefined)
    return value.triangle === undefined && isPositiveId(value.cadFaceId);
  return (
    Array.isArray(value.triangle) &&
    value.triangle.length === 3 &&
    value.triangle.every((node) => Number.isInteger(node) && node >= 0)
  );
}

function isPlotView(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { legendRanges, averaging, deformScale, probes } = value;
  return (
    isRecord(legendRanges) &&
    Object.entries(legendRanges).every(
      ([field, range]) =>
        RESULT_TYPES.includes(field as ResultType) &&
        isRecord(range) &&
        isFiniteNumber(range.min) &&
        isFiniteNumber(range.max),
    ) &&
    isRecord(averaging) &&
    AVERAGING_METHODS.includes(averaging.method as AveragingMethod) &&
    isFiniteNumber(averaging.threshold) &&
    averaging.threshold >= 0 &&
    averaging.threshold <= 1 &&
    typeof averaging.acrossBodies === "boolean" &&
    isRecord(deformScale) &&
    (deformScale.mode === "auto" ||
      (deformScale.mode === "manual" &&
        isFiniteNumber(deformScale.factor) &&
        deformScale.factor >= 0)) &&
    Array.isArray(probes) &&
    probes.every(isProbe)
  );
}

function isPlot(value: unknown): boolean {
  if (!isRecord(value) || !isPositiveId(value.id)) return false;
  const { source, field, section, name, view } = value;
  const fieldFits =
    source === "static"
      ? RESULT_TYPES.includes(field as ResultType)
      : source === "density" && field === null;
  const sectionFits =
    section === null ||
    (isRecord(section) &&
      [0, 1, 2].includes(section.axis as number) &&
      isFiniteNumber(section.position) &&
      typeof section.flipped === "boolean");
  return (
    fieldFits &&
    sectionFits &&
    (name === null || typeof name === "string") &&
    isPlotView(view)
  );
}

// The plots' shape, ids that name one plot and one probe each, and a shown
// plot among them; whether each plot's run is in the file is checked once
// the results are read (restoredPlots).
function checkResultPlots(plots: unknown, shown: unknown): void {
  const refuse = () => new Error(tr(fileRefusalMessages).resultPlots);
  if (!Array.isArray(plots) || plots.length === 0 || !plots.every(isPlot))
    throw refuse();
  const valid = plots as ResultPlot[];
  const ids = valid.map((plot) => plot.id);
  const probeIds = valid.flatMap((plot) =>
    plot.view.probes.map((probe) => probe.id),
  );
  if (new Set(ids).size !== ids.length) throw refuse();
  if (new Set(probeIds).size !== probeIds.length) throw refuse();
  if (shown !== undefined && !ids.includes(shown as number)) throw refuse();
}

function restoredPlots(
  meta: KofemFieldData,
  result: AnalysisState["result"],
  densityResult: DensityResult | null,
): ResultPlot[] | null {
  if (meta.resultPlots === undefined) return null;
  const ranMissing = meta.resultPlots.some((plot) =>
    plot.source === "static" ? result === null : densityResult === null,
  );
  if (ranMissing) throw new Error(tr(fileRefusalMessages).resultPlots);
  return meta.resultPlots;
}

const isPositiveNumber = (value: unknown): boolean =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

// The warning of a broken load path names the length scale to change.
function isMeasuredDesign(run: Record<string, unknown>): boolean {
  const { loadPathBroken, lengthScale, fullCompliance } = run;
  return (
    (loadPathBroken === undefined || typeof loadPathBroken === "boolean") &&
    (lengthScale === undefined
      ? loadPathBroken !== true
      : isPositiveNumber(lengthScale)) &&
    (fullCompliance === undefined || isPositiveNumber(fullCompliance))
  );
}

function checkTopOptRun(value: unknown): void {
  const run =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : null;
  const valid =
    run !== null &&
    typeof run.converged === "boolean" &&
    (run.cancelled === undefined ||
      (run.cancelled === true && run.converged === false)) &&
    Number.isInteger(run.iterations) &&
    (run.iterations as number) > 0 &&
    Array.isArray(run.history) &&
    run.history.length > 0 &&
    run.history.every(isHistoryEntry) &&
    typeof run.levelSet === "boolean" &&
    isMeasuredDesign(run) &&
    (run.run === undefined ||
      (typeof run.run === "object" && run.run !== null));
  if (!valid) throw new Error(tr(fileRefusalMessages).topOptRun);
}

function checkCadFaces(value: unknown): void {
  if (!Array.isArray(value) || !value.every(isCadFace))
    throw new Error(tr(fileRefusalMessages).cadFaces);
}

// A 2D mesh names a 2D body with a basis, its plane's frame and its section
// edges (KOF-522); anything else would be solved as some other model.
function checkPlaneMesh(value: unknown, properties: Property[]): void {
  const mesh = value as Partial<PlaneMesh> | null;
  const frame = mesh?.frame;
  if (
    typeof mesh !== "object" ||
    mesh === null ||
    !Array.isArray(mesh.bodyIds) ||
    mesh.bodyIds.length === 0 ||
    !mesh.bodyIds.every((id) => Number.isInteger(id)) ||
    !Array.isArray(mesh.bases) ||
    mesh.bases.length !== mesh.bodyIds.length ||
    !frame ||
    !isVec3(frame.origin) ||
    !isVec3(frame.u) ||
    !isVec3(frame.v) ||
    !isVec3(frame.normal) ||
    !Array.isArray(mesh.edges) ||
    !mesh.edges.every(
      (e) =>
        Number.isInteger(e.a) &&
        Number.isInteger(e.b) &&
        Number.isInteger(e.face),
    ) ||
    !Array.isArray(mesh.edgeMidpoints) ||
    !mesh.edgeMidpoints.every(
      (m) => Number.isInteger(m.a) && Number.isInteger(m.b) && isVec3(m.point),
    )
  )
    throw new Error(tr(fileRefusalMessages).planeMesh);
  for (const id of mesh.bodyIds) {
    const body = properties.find((p) => p.id === id);
    if (
      !body ||
      !isPlaneDiscretization(body.discretization) ||
      !body.planeBasis
    )
      throw new Error(tr(fileRefusalMessages).planeMeshBody(id));
  }
}

// A Beam body's axis and section mesh (KOF-552): whole points and triangles
// over its vertices, or the solve would measure some other section.
function checkBeamBody(property: Property): void {
  const beam = property.beamBody as Partial<BeamBody>;
  const vertices = beam.sectionVertices;
  const triangles = beam.sectionTriangles;
  const count = Array.isArray(vertices) ? vertices.length / 3 : 0;
  const valid =
    isPositiveId(beam.startFace) &&
    isPositiveId(beam.endFace) &&
    isVec3(beam.start) &&
    isVec3(beam.end) &&
    isVec3(beam.direction) &&
    isPositive(beam.length) &&
    isPositive(beam.sectionSize) &&
    Array.isArray(vertices) &&
    Number.isInteger(count) &&
    count >= 3 &&
    vertices.every((c) => typeof c === "number" && Number.isFinite(c)) &&
    Array.isArray(triangles) &&
    triangles.length > 0 &&
    triangles.length % 3 === 0 &&
    triangles.every((v) => Number.isInteger(v) && v >= 0 && v < count);
  if (!valid) throw new Error(tr(fileRefusalMessages).beamBody(property.id));
}

function checkPlaneResult(value: unknown): void {
  const idealisation = (value as { idealisation?: unknown } | null)
    ?.idealisation;
  if (idealisation !== "plane_stress" && idealisation !== "plane_strain")
    throw new Error(
      tr(fileRefusalMessages).planeResult(JSON.stringify(idealisation)),
    );
}

// Version 1 held every direction of a support at one `value`; version 2 holds
// each at its own, in `values`. A version 1 support's value becomes the value
// of each of its directions.
function upgradeVersion1(meta: Record<string, unknown>): void {
  if (!Array.isArray(meta.bcGroups)) return;
  meta.bcGroups = (meta.bcGroups as Record<string, unknown>[]).map(
    ({ value, faces, ...group }) => ({
      ...group,
      values: Array.isArray(group.dofs) ? group.dofs.map(() => value) : [],
      faces,
    }),
  );
}

function checkSupportValues(groups: Record<string, unknown>[]): void {
  const refuse = tr(fileRefusalMessages);
  for (const [i, group] of groups.entries()) {
    if (!Array.isArray(group.dofs))
      throw new Error(
        refuse.notArray(`bcGroups[${i}].dofs`, typeof group.dofs),
      );
    if (!Array.isArray(group.values))
      throw new Error(
        refuse.notArray(`bcGroups[${i}].values`, typeof group.values),
      );
    if (group.values.length !== group.dofs.length)
      throw new Error(
        refuse.supportValueCount(
          String(group.id),
          group.dofs.length,
          group.values.length,
        ),
      );
    if (!group.values.every((v) => typeof v === "number" && isFinite(v)))
      throw new Error(refuse.supportValueNotFinite(String(group.id)));
  }
}

// The load cases (KOF-685): two or more, each with an id of its own, a name
// and a weight, the shown one among them, and the solved ones beside it. Each
// load names the cases it acts in, and none does in a file without cases.
function checkLoadCases(value: unknown, loads: unknown[]): void {
  const named = (load: unknown) =>
    isRecord(load) ? load.loadCaseIds : undefined;
  const refuse = () => new Error(tr(fileRefusalMessages).loadCases);
  if (value === undefined) {
    if (loads.some((load) => named(load) !== undefined)) throw refuse();
    return;
  }
  if (!isRecord(value) || !Array.isArray(value.cases)) throw refuse();
  const { cases, shown, next, otherResults } = value;
  const isCase = (c: unknown) =>
    isRecord(c) &&
    isPositiveId(c.id) &&
    typeof c.name === "string" &&
    c.name.trim() !== "" &&
    isPositive(c.weight);
  if (cases.length < 2 || !cases.every(isCase)) throw refuse();
  const ids = (cases as LoadCase[]).map((c) => c.id);
  const known = (id: unknown) => ids.includes(id as number);
  const distinct = (list: unknown[]) => new Set(list).size === list.length;
  const isOther = (other: unknown) =>
    isRecord(other) && known(other.id) && other.id !== shown;
  if (
    !distinct(ids) ||
    !known(shown) ||
    !isPositiveId(next) ||
    (next as number) <= Math.max(...ids) ||
    !Array.isArray(otherResults) ||
    !otherResults.every(isOther) ||
    !distinct(otherResults.map((other: { id: number }) => other.id))
  )
    throw refuse();
  for (const { planeResult } of otherResults as SavedResultParts[])
    if (planeResult !== undefined) checkPlaneResult(planeResult);
  const inCases = (list: unknown) =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.every(known) &&
    distinct(list);
  if (!loads.every((load) => inCases(named(load)))) throw refuse();
}

function parseMetadata(xml: string): KofemFieldData {
  const match = xml.match(
    /<DataArray[^>]*Name="KoFEM"[^>]*>([\s\S]*?)<\/DataArray>/,
  );
  if (!match) throw new NotKofemFileError(tr(fileRefusalMessages).noKofemEntry);
  let raw: unknown;
  try {
    raw = JSON.parse(decodeVtkBinary(match[1].trim()));
  } catch (err) {
    throw new NotKofemFileError(
      tr(fileRefusalMessages).notJson((err as Error).message),
    );
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new NotKofemFileError(tr(fileRefusalMessages).notObject);
  const meta = raw as Record<string, unknown>;

  if (meta.format !== ANALYSIS_FILE_FORMAT)
    throw new NotKofemFileError(
      tr(fileRefusalMessages).wrongFormat(
        ANALYSIS_FILE_FORMAT,
        String(meta.format),
      ),
    );
  if (meta.version === 1) {
    upgradeVersion1(meta);
    meta.version = ANALYSIS_FILE_VERSION;
  }
  if (meta.version !== ANALYSIS_FILE_VERSION)
    throw new Error(
      tr(fileRefusalMessages).unsupportedVersion(
        String(meta.version),
        ANALYSIS_FILE_VERSION,
      ),
    );

  for (const field of [
    "elementTypes",
    "materials",
    "properties",
    "bcGroups",
    "loadGroups",
  ])
    if (!Array.isArray(meta[field]))
      throw new Error(
        tr(fileRefusalMessages).notArray(field, typeof meta[field]),
      );

  // A support or load is told apart by its name alone (KOF-339): the Name
  // field refuses a blank one, and so does the file.
  const refuse = tr(fileRefusalMessages);
  for (const [field, noName, blankName] of [
    ["bcGroups", refuse.supportNoName, refuse.supportBlankName],
    ["loadGroups", refuse.loadNoName, refuse.loadBlankName],
  ] as const)
    for (const group of meta[field] as Record<string, unknown>[]) {
      if (typeof group.name !== "string")
        throw new Error(noName(String(group.id)));
      if (group.name.trim() === "")
        throw new Error(blankName(String(group.id)));
    }

  checkLoadCases(meta.loadCases, meta.loadGroups as unknown[]);
  checkSupportValues(meta.bcGroups as Record<string, unknown>[]);
  checkYieldStrengths(meta.materials as Record<string, unknown>[]);
  checkMaterialLaws(meta.materials as Record<string, unknown>[]);
  if (meta.faceSizes !== undefined) checkFaceSizes(meta.faceSizes);
  if (meta.meshSizes !== undefined) checkMeshSizes(meta.meshSizes);
  if (meta.cadFaces !== undefined) checkCadFaces(meta.cadFaces);
  if (meta.topOptRun !== undefined) checkTopOptRun(meta.topOptRun);
  if (meta.resultPlots !== undefined || meta.shownPlotId !== undefined)
    checkResultPlots(meta.resultPlots, meta.shownPlotId);
  if (meta.largeDeformation !== undefined)
    checkLargeDeformation(meta.largeDeformation);
  if (meta.generalContact !== undefined)
    checkGeneralContact(meta.generalContact);

  // Ties postdate the first analysis files, so absence is legitimate — but a
  // present entry of the wrong shape is not.
  if (meta.tieGroups !== undefined && !Array.isArray(meta.tieGroups))
    throw new Error(refuse.notArray("tieGroups", typeof meta.tieGroups));
  if (meta.contactGroups !== undefined && !Array.isArray(meta.contactGroups))
    throw new Error(
      refuse.notArray("contactGroups", typeof meta.contactGroups),
    );
  if (meta.contactGroups !== undefined) checkContactSliding(meta.contactGroups);
  if (meta.couplingGroups !== undefined && !Array.isArray(meta.couplingGroups))
    throw new Error(
      refuse.notArray("couplingGroups", typeof meta.couplingGroups),
    );
  const temperature: unknown = meta.temperature;
  if (
    temperature !== undefined &&
    temperature !== null &&
    !(
      typeof temperature === "object" &&
      typeof (temperature as { formula?: unknown }).formula === "string" &&
      (temperature as { formula: string }).formula.trim() !== ""
    )
  )
    throw new Error(refuse.temperature(JSON.stringify(temperature)));
  const acceleration: unknown = meta.acceleration;
  if (
    acceleration !== undefined &&
    acceleration !== null &&
    bodyAccelerationOf(acceleration) === null
  )
    throw new Error(refuse.acceleration(JSON.stringify(acceleration)));

  // TO settings postdate the first analysis files, so absence is legitimate —
  // but a present block of the wrong shape is not. The numeric fields are the
  // raw strings the user typed (validated when a run starts), so only their
  // type is checked here, not their range.
  if (meta.topOpt !== undefined) {
    const topOptRaw = meta.topOpt;
    if (
      typeof topOptRaw !== "object" ||
      topOptRaw === null ||
      Array.isArray(topOptRaw)
    )
      throw new Error(refuse.topOptNotObject(typeof topOptRaw));
    const to = topOptRaw as Record<string, unknown>;
    // Legacy: files written before the level-set method carry no `method` — every
    // one of them was a SIMP setup.
    if (to.method === undefined) to.method = "simp";
    if (!TOPOPT_METHODS.includes(to.method as TopOptMethod))
      throw new Error(refuse.topOptMethod(String(to.method)));
    if (!TOPOPT_OBJECTIVES.includes(to.objective as TopOptObjective))
      throw new Error(refuse.topOptObjective(String(to.objective)));
    for (const field of TOPOPT_NUMERIC_FIELDS)
      if (typeof to[field] !== "string")
        throw new Error(refuse.topOptString(field, typeof to[field]));
    if (TOPOPT_STRESS_FIELDS.every((field) => to[field] === undefined)) {
      for (const field of TOPOPT_STRESS_FIELDS)
        to[field] = DEFAULT_TOPOPT_SETTINGS[field];
    } else {
      if (typeof to.stressConstraint !== "boolean")
        throw new Error(
          refuse.topOptBoolean("stressConstraint", typeof to.stressConstraint),
        );
      for (const field of ["maxStress", "stressP"] as const)
        if (typeof to[field] !== "string")
          throw new Error(refuse.topOptString(field, typeof to[field]));
      if (
        !STRESS_AGGREGATIONS.includes(to.stressAggregation as StressAggregation)
      )
        throw new Error(refuse.topOptAggregation(String(to.stressAggregation)));
    }
    // Legacy: a file written before KOF-644 ran without the layer at loads
    // and supports, so its setup is the one with the option off.
    if (to.keepLoadsAndSupportsSolid === undefined)
      to.keepLoadsAndSupportsSolid = false;
    if (typeof to.keepLoadsAndSupportsSolid !== "boolean")
      throw new Error(
        refuse.topOptBoolean(
          "keepLoadsAndSupportsSolid",
          typeof to.keepLoadsAndSupportsSolid,
        ),
      );
    // Legacy: a file written before KOF-249 ran without the projection.
    if (to.projection === undefined) to.projection = false;
    if (typeof to.projection !== "boolean")
      throw new Error(refuse.topOptBoolean("projection", typeof to.projection));
  }

  if (
    meta.elementOrder !== undefined &&
    meta.elementOrder !== 1 &&
    meta.elementOrder !== 2
  )
    throw new Error(refuse.elementOrder(JSON.stringify(meta.elementOrder)));
  // Legacy: a block in the v0.5.0 / v0.6.0 shape is migrated by parseHandCheck.
  if (meta.handCheck !== undefined)
    meta.handCheck = parseHandCheck(meta.handCheck);

  if (typeof meta.modelName !== "string") throw new Error(refuse.modelName);
  // Legacy: the standalone "Mesh" mode was merged into "geometry".
  if (meta.mode === "mesh") meta.mode = "geometry";
  if (!APP_MODES.includes(meta.mode as AppMode))
    throw new Error(refuse.unknownMode(String(meta.mode)));
  if (!VIEW_REPRS.includes(meta.viewRepr as (typeof VIEW_REPRS)[number]))
    throw new Error(refuse.unknownViewRepr(String(meta.viewRepr)));
  if (!RESULT_TYPES.includes(meta.resultType as ResultType))
    throw new Error(refuse.unknownResultType(String(meta.resultType)));
  for (const t of meta.elementTypes as unknown[])
    if (!ELEMENT_TYPES.includes(t as ElementType))
      throw new Error(refuse.unknownElementType(String(t)));
  if (meta.planeMesh !== undefined) {
    // Before KOF-635 a quadratic 2D triangle was straight-sided, and a 2D
    // mesh was saved without curve points: it opens as it was solved.
    const saved = meta.planeMesh as Partial<PlaneMesh> | null;
    if (
      saved !== null &&
      typeof saved === "object" &&
      !("edgeMidpoints" in saved)
    )
      saved.edgeMidpoints = [];
    checkPlaneMesh(meta.planeMesh, meta.properties as Property[]);
  }
  for (const property of meta.properties as Property[])
    if (property.beamBody !== undefined) checkBeamBody(property);
  if (meta.planeResult !== undefined) checkPlaneResult(meta.planeResult);

  return meta as unknown as KofemFieldData;
}

export function parseAnalysisFile(text: string): AnalysisState {
  if (!/<VTKFile[^>]*type="UnstructuredGrid"/.test(text))
    throw new NotKofemFileError(tr(fileRefusalMessages).notVtu);

  const meta = parseMetadata(text);

  const piece = text.match(
    /<Piece[^>]*NumberOfPoints="(\d+)"[^>]*NumberOfCells="(\d+)"/,
  );
  if (!piece) throw new NotKofemFileError(tr(fileRefusalMessages).noPiece);
  const nPoints = Number(piece[1]);
  const nCells = Number(piece[2]);

  const coords = parseNumbers(dataArrayContent(text, "Points"), "Points");
  expectLength(coords.length, 3 * nPoints, "Points");
  const nodeIds = parseNumbers(dataArrayContent(text, "NodeId"), "NodeId");
  expectLength(nodeIds.length, nPoints, "NodeId");

  const nodes: Node[] = [];
  for (let i = 0; i < nPoints; i++)
    nodes.push({
      id: nodeIds[i],
      x: coords[3 * i],
      y: coords[3 * i + 1],
      z: coords[3 * i + 2],
    });

  const connectivity = parseNumbers(
    dataArrayContent(text, "connectivity"),
    "connectivity",
  );
  const offsets = parseNumbers(dataArrayContent(text, "offsets"), "offsets");
  expectLength(offsets.length, nCells, "offsets");
  const elementIds = parseNumbers(
    dataArrayContent(text, "ElementId"),
    "ElementId",
  );
  expectLength(elementIds.length, nCells, "ElementId");
  const propertyIds = parseNumbers(
    dataArrayContent(text, "PropertyId"),
    "PropertyId",
  );
  expectLength(propertyIds.length, nCells, "PropertyId");
  expectLength(meta.elementTypes.length, nCells, "elementTypes");

  const elements: Element[] = [];
  let start = 0;
  for (let c = 0; c < nCells; c++) {
    const end = offsets[c];
    if (end < start || end > connectivity.length)
      throw new Error(
        tr(fileRefusalMessages).cellOffset(c, end, connectivity.length),
      );
    const elNodeIds: number[] = [];
    for (let i = start; i < end; i++) {
      const idx = connectivity[i];
      if (idx < 0 || idx >= nPoints)
        throw new Error(tr(fileRefusalMessages).cellPoint(c, idx, nPoints));
      elNodeIds.push(nodeIds[idx]);
    }
    elements.push({
      id: elementIds[c],
      type: meta.elementTypes[c],
      nodeIds: elNodeIds,
      propertyId: propertyIds[c],
    });
    start = end;
  }

  const result = restoredResult(text, meta, "", nodes, elements, meta);
  const cases = restoredLoadCases(text, meta, result, nodes, elements);

  // A file written before ties existed carries none. The counter is then not
  // guessed but derived from the ties actually present, so an id can never be
  // reused whatever the file contained.
  // A tie saved before the constraint method existed was a node-merge.
  const tieGroups = (meta.tieGroups ?? []).map((tie) => ({
    ...tie,
    method: tieMethod(tie),
  }));
  const nextTieGroupId =
    meta.nextTieGroupId ??
    tieGroups.reduce((highest, tie) => Math.max(highest, tie.id), 0) + 1;
  const contactGroups = (meta.contactGroups ?? []).map(contactGroup);
  const nextContactGroupId =
    meta.nextContactGroupId ??
    contactGroups.reduce((highest, c) => Math.max(highest, c.id), 0) + 1;
  const couplingGroups = meta.couplingGroups ?? [];
  const nextCouplingGroupId =
    meta.nextCouplingGroupId ??
    couplingGroups.reduce((highest, c) => Math.max(highest, c.id), 0) + 1;

  const interfaces = restoreInterfaces(meta.stepSurface, meta.interfaces);
  const analysis: Omit<AnalysisState, "resultPlots" | "shownPlotId"> = {
    modelName: meta.modelName,
    mode: meta.mode,
    viewRepr: savedViewRepr(meta.viewRepr),
    nodes,
    elements,
    materials: meta.materials.map(modelMaterial),
    properties: meta.properties,
    bcGroups: meta.bcGroups,
    loadGroups: meta.loadGroups,
    tieGroups,
    contactGroups,
    couplingGroups,
    waitingGroups: waitingGroupsOf(meta.waitingGroups),
    // A file written before temperature changes existed (KOF-449) has none.
    temperature: meta.temperature ?? null,
    // Nor weight and inertia, in a file written before them.
    acceleration: meta.acceleration ?? null,
    nextBcGroupId: meta.nextBcGroupId,
    nextLoadGroupId: meta.nextLoadGroupId,
    nextTieGroupId,
    nextContactGroupId,
    nextCouplingGroupId,
    nextFaceEntryId: meta.nextFaceEntryId,
    nextMatId: meta.nextMatId,
    stepSurface: meta.stepSurface,
    interfaces,
    meshRemovedInterfaceIds: restoreMeshRemovedInterfaces(
      interfaces,
      meta.meshRemovedInterfaceIds,
    ),
    volMesh: meta.volMesh,
    surfaceTriangles: meta.surfaceTriangles,
    surfaceFaceIds: meta.surfaceFaceIds,
    midSurfaceLinks: meta.midSurfaceLinks ?? null,
    shellRoutes: meta.shellRoutes ?? [],
    // A file written before 2D models (KOF-522) has a 3D mesh.
    planeMesh: meta.planeMesh ?? null,
    result,
    ...cases,
    resultType: meta.resultType,
    topOpt: meta.topOpt,
    // eslint-disable-next-line kofem/no-silent-fallback -- files written before the order was saved carry none; linear is the app's documented default order
    elementOrder: meta.elementOrder ?? 1,
    largeDeformation: meta.largeDeformation !== undefined,
    loadIncrements:
      // eslint-disable-next-line kofem/no-silent-fallback -- a file without large deformation was solved with it off; the count matters only once the user turns it on, and starts at the app's default as in a new analysis
      meta.largeDeformation?.increments ?? DEFAULT_LOAD_INCREMENTS,
    generalContact:
      meta.generalContact === undefined
        ? null
        : generalContact(meta.generalContact),
    // Only gallery examples carry a hand check.
    handCheck: meta.handCheck ?? null,
    faceSizes: meta.faceSizes ?? [],
    meshSizes: meta.meshSizes ?? null,
    cadFaces: meta.cadFaces ?? null,
    geometryEdits:
      meta.geometryEdits === undefined ? [] : readEdits(meta.geometryEdits),
    densityResult:
      meta.topOptRun === undefined
        ? null
        : restoredTopOptRun(text, meta.topOptRun, elements, nPoints),
  };
  return {
    ...analysis,
    resultPlots: restoredPlots(meta, result, analysis.densityResult),
    shownPlotId: meta.shownPlotId ?? null,
  };
}

// The result in the arrays that end in `suffix`, or null when there is none.
function restoredResult(
  text: string,
  parts: SavedResultParts,
  suffix: string,
  nodes: Node[],
  elements: Element[],
  { elementOrder }: Pick<KofemFieldData, "elementOrder">,
): SolverResult | null {
  const has = (name: string) =>
    new RegExp(`<DataArray[^>]*Name="${name}${suffix}"`).test(text);
  const read = (name: string, count: number): Float64Array => {
    const values = parseNumbers(
      dataArrayContent(text, `${name}${suffix}`),
      name,
    );
    expectLength(values.length, count, name);
    return new Float64Array(values);
  };
  if (!has("Displacement")) return null;
  const result: SolverResult = {
    displacements: read("Displacement", 3 * nodes.length),
  };
  if (has("Rotation")) result.rotations = read("Rotation", 3 * nodes.length);
  if (has("VonMises")) result.vonMises = read("VonMises", elements.length);
  const corners = cornersOf(elements);
  if (has("Stress")) result.stress = uniformStress(read("Stress", 6 * corners));
  else if (has("StressTop") || has("StressMiddle") || has("StressBottom"))
    result.stress = {
      top: read("StressTop", 6 * corners),
      middle: read("StressMiddle", 6 * corners),
      bottom: read("StressBottom", 6 * corners),
    };
  if (parts.planeResult !== undefined)
    result.plane = {
      idealisation: parts.planeResult.idealisation,
      // The result was solved at the model's order: changing the order
      // clears the result, so a file never holds one of another order.
      order: elementOrder === 2 ? 2 : 1,
      outOfPlane: read("OutOfPlane", corners),
    };
  if (parts.contactResult !== undefined)
    result.contact = restoredContactResult(
      parts.contactResult,
      new Set(nodes.map((node) => node.id)),
    );
  return result;
}

// The load cases (KOF-685) and their results; a file without them is of a
// model with one case.
function restoredLoadCases(
  text: string,
  meta: KofemFieldData,
  shownResult: SolverResult | null,
  nodes: Node[],
  elements: Element[],
): Pick<
  AnalysisState,
  "loadCases" | "activeLoadCaseId" | "nextLoadCaseId" | "loadCaseResults"
> {
  const saved = meta.loadCases;
  if (saved === undefined)
    return {
      loadCases: [],
      activeLoadCaseId: null,
      nextLoadCaseId: 1,
      loadCaseResults: [],
    };
  const loadCaseResults = saved.cases.flatMap(({ id }): LoadCaseResult[] => {
    if (id === saved.shown)
      return shownResult === null
        ? []
        : [{ loadCaseId: id, result: shownResult }];
    const parts = saved.otherResults.find((other) => other.id === id);
    if (parts === undefined) return [];
    const result = restoredResult(
      text,
      parts,
      caseSuffix(id),
      nodes,
      elements,
      meta,
    );
    if (result === null)
      throw new Error(
        tr(fileRefusalMessages).missingDataArray(
          `Displacement${caseSuffix(id)}`,
        ),
      );
    return [{ loadCaseId: id, result }];
  });
  return {
    loadCases: saved.cases,
    activeLoadCaseId: saved.shown,
    nextLoadCaseId: saved.next,
    loadCaseResults,
  };
}

function restoredTopOptRun(
  text: string,
  saved: SavedTopOptRun,
  elements: Element[],
  nPoints: number,
): DensityResult {
  const density = parseNumbers(dataArrayContent(text, "Density"), "Density");
  expectLength(
    density.length,
    orderedDesignElements(elements).length,
    "Density",
  );
  const levelSet = saved.levelSet
    ? parseNumbers(dataArrayContent(text, "LevelSet"), "LevelSet")
    : null;
  if (levelSet !== null) expectLength(levelSet.length, nPoints, "LevelSet");
  return {
    density: Float64Array.from(density),
    ...(levelSet !== null ? { levelSet: Float64Array.from(levelSet) } : {}),
    history: saved.history,
    outcome:
      saved.cancelled === true ? "cancelled" : finishedOutcome(saved.converged),
    iterations: saved.iterations,
    ...(saved.run ? { run: legacyRunSettings(saved.run) } : {}),
    ...measuredOfDesign(saved),
  };
}

// Legacy: a design saved before KOF-644 ran without the layer at loads and
// supports, and one saved before KOF-249 without the projection; their
// settings did not name the option.
function legacyRunSettings(run: TopOptSettings): TopOptSettings {
  const keep: unknown = run.keepLoadsAndSupportsSolid;
  const projection: unknown = run.projection;
  return {
    ...run,
    ...(keep === undefined ? { keepLoadsAndSupportsSolid: false } : {}),
    ...(projection === undefined ? { projection: false } : {}),
  };
}
