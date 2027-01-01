/// <reference lib="webworker" />
// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Runs kofem-wasm off the main thread so heavy solves don't freeze the UI.

import { SHELL_SURFACES, type ElementStress } from "../lib/stressFields";
import createModule, { EngineLoadError } from "../wasm/pkg/kofem_wasm.js";
import {
  ContactPairs,
  GeneralContactOptions,
  Couplings,
  ElasticModel,
  freeRigidMotions,
  MixedModel,
  MortarSurface,
  PlaneModel,
  PlaneSettings,
  ShellModel,
  SolveOptions,
  Ties,
  MasterFaces,
  evaluateFieldExpression,
  takePanicMessage,
  tieMortarWeights,
  TopologyRun,
  TopologySettings,
  LoadCases,
} from "../wasm/fem/kofem_wasm.js";
import { FemLoadError, loadFemModule } from "../lib/femModule.js";
import type {
  EngineLoadProgress,
  KofemModule,
} from "../wasm/pkg/kofem_wasm.js";
import type { CgLimitProgress } from "../lib/solve/contracts.js";
import type { ContactResult } from "../lib/contact.js";
import {
  type ParseStepPayload,
  type SplitGeometryPayload,
  type BooleanGeometryPayload,
  type RepairHingesPayload,
  type SplitConeTipsPayload,
  type RepairFacesPayload,
  type CloseGapsPayload,
  type VolumeMeshPayload,
  type PlaneBasisPayload,
  type BeamCheckPayload,
  type BeamBodiesPayload,
  type CaseLoads,
  type PlaneSolvePayload,
  type SolveModel,
  type SolvePayload,
  type StageProgress,
  type LoadPathCheckPayload,
  type TopOptPayload,
  type VolumeSolveModel,
  type VolumeSolvePayload,
  unknownSolveModelKind,
} from "./solverTypes.js";
import {
  thinWallFindings,
  type ThinWallCheckInput,
} from "../lib/solve/thinWall.js";
import { describeShellRoute } from "../lib/cadShell.js";
import {
  describeError,
  errorSummary,
  type ExceptionDecoder,
} from "../lib/engineError.js";
import {
  netgenStep,
  withStageReport,
  type StageLog,
} from "../lib/analysisProgress.js";
import { shellMeshOptions, storedMesh } from "../lib/storedMesh.js";
import {
  loadNetgenRs,
  meshWithNetgenRs,
  netgenRsRefusal,
} from "../lib/netgenRs.js";
import { NETGEN_OPTIONS, TESSELLATION_OPTIONS } from "../lib/engineOptions.js";
import {
  inStage,
  inStageAsync,
  inLoadCase,
  rustFailureClass,
  splitLoadCase,
  splitStage,
  type FailureStage,
} from "../lib/workerError.js";
import { explainRustFailure } from "../lib/solve/rustFailure.js";
import {
  prepareAutoShellSolve,
  type AutoCoupledSolve,
  type PureShellSolve,
} from "../lib/solve/autoShell.js";
import {
  buildCoupledEngineModel,
  coupledSupportOwners,
  mapMixedResult,
  mapMixedStress,
  type SolveLog,
} from "../lib/solve/coupled.js";
import {
  routePlane,
  routeSolve,
  routeTopOpt,
  routeVolume,
  topOptStartLog,
  type TopOptDomain,
  type VolumeRoute,
} from "../lib/solve/route.js";
import {
  mapCases,
  oneCase,
  onlyResult,
  type SolveCases,
} from "../lib/solve/loadCaseRun.js";
import { buildShellEngineModel } from "../lib/solve/shell.js";
import { solveShellCasesInRust } from "../lib/solve/shellRust.js";
import {
  checkPlaneLoadCase,
  solvePlaneCasesInRust,
} from "../lib/solve/planeRust.js";
import {
  solveCoupledCasesInRust,
  type MixedLoads,
  type MixedPreconditionerName,
} from "../lib/solve/coupledRust.js";
import {
  isPreconditioner,
  isSolverMethod,
  modelAmgReason,
  solveCoupledSolidCasesInRust,
  solvePreconditioner,
  solveSolidCasesInRust,
  type Convergence,
  solverChoice,
  type Preconditioner,
  type SolverMethod,
} from "../lib/solve/amg.js";
import { constraintTieCount, tieRefusal } from "../lib/tie.js";
import { solidModelRefusal } from "../lib/solve/refusals.js";
import { tieWeighting } from "../lib/solve/tieMortar.js";
import {
  autoCoupledRigidBodyInput,
  coupledRigidBodyInput,
  modelRigidBodyInput,
  pureShellRigidBodyInput,
  routedRigidBodyInput,
  unheldBodiesMessage,
  type RigidBodyInput,
} from "../lib/solve/rigidBody.js";
import { expandTiedDisplacements, weldTies } from "../lib/solve/solid.js";
import {
  payloadSupportOwners,
  type ReactionSummary,
  type SupportOwners,
} from "../lib/solve/reactions.js";
import {
  coupledTopologyRun,
  checkLoadPath,
  finishOptimization,
  planeTopologyRun,
  shellTopologyRun,
  solidTopologyRun,
  type FinishRun,
  type OnDensity,
  type TopOptRunResult,
} from "../lib/solve/topOptRust.js";
import {
  coupledTopologyInputs,
  planeTopologyInput,
  shellTopologyInputs,
} from "../lib/solve/topOptCases.js";
import {
  keepSolidAtPool,
  keepSolidAtVertices,
} from "../lib/solve/keepSolid.js";
import { elementOrderOf } from "../lib/solve/messageDefaults.js";
import { decodeCadFaceProperties } from "../lib/cadFaceProperties.js";
import { meshPlaneBasisBodies } from "../lib/planeBasis.js";
import {
  checkBeamBody,
  meshBeamBodies,
  withBeamModel,
} from "../lib/beamBodies.js";
import { planeSolveResult, type PlaneResult } from "../lib/planeResult.js";
import { useLocaleStore } from "../i18n/useLocale";
import { loadLocale } from "../i18n/loadLocale";
import { inEnglish } from "../i18n/english";
import type { Locale } from "../i18n/locale";
import { serialTasks } from "./taskQueue";

let Module: KofemModule | null = null;
let activeTask: number | null = null;

// The request the engine's output belongs to (KOF-622), so the page writes it
// to that request's log. Output while the engine starts belongs to no request:
// it carries the id of sharedWorker's "init", 0.
const INIT_REQUEST = 0;
function outputOwner(): number {
  return activeTask === null ? INIT_REQUEST : activeTask;
}

let cgRequestId = 0;
let cgReply: { requestId: number; resolve: (extra: number) => void } | null =
  null;

function onCgLimit(progress: CgLimitProgress): Promise<number> {
  if (activeTask === null || cgReply)
    throw new Error("CG continuation requested outside an active solve");
  const requestId = ++cgRequestId;
  return new Promise((resolve) => {
    cgReply = { requestId, resolve };
    self.postMessage({ id: activeTask, cgLimit: { requestId, progress } });
  });
}

// True once tessellate_step has loaded the OCCT STEP shape into THIS worker's
// WASM module. The worker is torn down after every mesh (restartWorker in
// lib/volumeMesh) to start from a clean module after Netgen, so a re-mesh
// starts in a fresh module where this is false and the geometry must be
// reloaded from the original STEP bytes before meshing.
let geometryLoaded = false;

// The loaded engine's C++ exception decoder, or null before it has loaded.
function exceptionDecoder(): ExceptionDecoder | null {
  return Module === null ? null : Module.getExceptionMessage;
}

// The text of anything a task threw, a C++ exception decoded by the engine.
function describeTaskError(err: unknown): string {
  return describeError(err, exceptionDecoder());
}

// The engine's load progress, streamed to sharedWorker's status store
// (store/engineStore.ts): downloading → compiling → starting → ready | failed.
type EngineStatusMessage =
  | Exclude<EngineLoadProgress, { phase: "ready" }>
  | (Extract<EngineLoadProgress, { phase: "ready" }> & { initMs: number })
  | { phase: "failed"; stage: EngineLoadError["stage"]; detail: string };

function postEngineStatus(engineStatus: EngineStatusMessage) {
  self.postMessage({ id: 0, engineStatus });
}

// One load per worker, however many requests arrive while it runs: the
// "init" message sharedWorker sends at start-up and any import queued behind
// it share this promise. A failure stays failed — every later request gets the
// same error until sharedWorker.retryEngine() replaces the worker.
let initPromise: Promise<void> | null = null;

function ensureInit(): Promise<void> {
  if (!initPromise) initPromise = initEngine();
  return initPromise;
}

// Netgen prints four lines per overlapping pair of surface elements, and a bad
// surface has thousands of pairs: forwarding them freezes the page. The mesh
// result reports the overlaps themselves.
const OVERLAP_PAIR_LINE =
  /^\s*(?:WARNING: Intersecting elements |el[12] = np = |layer[12] = )/;

function isOverlapPairLine(text: string): boolean {
  return OVERLAP_PAIR_LINE.test(text);
}

// Load the engine and the Rust module (shell idealisation) together. Neither
// is ready without the other, so "ready" is held back until both are, and a
// failure of either is reported as the engine's failed status — the status
// bar's Retry then replaces the worker and loads both again.
async function initEngine() {
  const t0 = performance.now();
  let engineReady: Extract<EngineLoadProgress, { phase: "ready" }> | undefined;
  // The Rust module is small and can fail while the engine still downloads;
  // its later progress must not paint over the failure.
  let failed = false;
  try {
    // Promise.all, so a failure of either is caught here and the other's
    // later rejection is still handled.
    const [engine] = await Promise.all([
      createModule({
        print: (text: string) => {
          if (!isOverlapPairLine(text))
            self.postMessage({ id: outputOwner(), log: `[wasm] ${text}` });
          const step = netgenStep(text);
          if (step !== null) postStage(outputOwner(), step);
        },
        printErr: (text: string) =>
          self.postMessage({ id: outputOwner(), log: `[wasm:err] ${text}` }),
        onProgress: (progress) => {
          if (progress.phase === "ready") engineReady = progress;
          else if (!failed) postEngineStatus(progress);
        },
      }),
      loadFemModule(),
    ]);
    Module = engine;
    if (!engineReady)
      throw new Error("The engine finished loading without reporting ready");
  } catch (err) {
    failed = true;
    postEngineStatus({
      phase: "failed",
      stage:
        err instanceof EngineLoadError || err instanceof FemLoadError
          ? err.stage
          : "instantiate",
      detail: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
  postEngineStatus({ ...engineReady, initMs: performance.now() - t0 });
}
function m(): KofemModule {
  if (!Module)
    throw new Error("WASM module not initialised — await ensureInit() first");
  return Module;
}

// Group a flat typed array (xyz / abc interleaved) into [a, b, c] tuples.
// The engine returns binary typed arrays instead of JSON strings (issue #166);
// the store's types hold nested tuples, so unpack at this boundary —
// far cheaper than the previous JSON.parse of a multi-MB text payload.
function chunk3(
  flat: Float32Array | Uint32Array | Int32Array,
): [number, number, number][] {
  const n = (flat.length / 3) | 0;
  const out = new Array<[number, number, number]>(n);
  for (let i = 0; i < n; i++) {
    const j = 3 * i;
    out[i] = [flat[j], flat[j + 1], flat[j + 2]];
  }
  return out;
}

// ── parse_step ────────────────────────────────────────────────────────────────

// Load CAD bytes into this worker's engine and build the store's view of them:
// the display tessellation. Shared by the import and by every geometry edit,
// which both end in a freshly loaded file.
function loadGeometry(bytes: Uint8Array, format: string) {
  const opts = JSON.stringify({ ...TESSELLATION_OPTIONS, format });
  const {
    vertices,
    triangles,
    triangleBodyIds,
    triangleFaceIds,
    bodyCount,
    openSurface,
  } = m().tessellate_step(bytes, opts);
  // tessellate_step stores the OCCT shape in the module — record that so a
  // subsequent volume_mesh in this same worker can skip the reload.
  geometryLoaded = true;
  // Measured on the exact CAD faces while the shape is cached: meshing frees
  // the cache, and the status bar describes a picked face long after.
  const cadFaces = decodeCadFaceProperties(m().cad_face_properties());
  // Return as {points, triangles} to match the StepTessellation type used by
  // the store; tessellate_step returns flat Float32/Uint32 typed arrays.
  // bodyCount (#353) drives the per-body material assignment UI; bodyIds
  // (one per triangle) drives per-body colour / highlight / hide; faceIds (one
  // per triangle) drive CAD-face picking and the face outlines of the split tool.
  return {
    points: chunk3(vertices),
    triangles: chunk3(triangles),
    bodyIds: Array.from(triangleBodyIds),
    faceIds: Array.from(triangleFaceIds),
    openSurface: openSurface && {
      edges: Array.from(openSurface.edges),
      gap: openSurface.gap,
      leftOut: Array.from(openSurface.leftOut),
    },
    bodyCount,
    cadFaces,
  };
}

function handleParseStep(id: number, payload: ParseStepPayload) {
  self.postMessage({
    id,
    ok: true,
    ...inStage("geometry_import", () =>
      // eslint-disable-next-line kofem/no-silent-fallback -- format is optional in the parse_step message; absent means STEP, the primary import path
      loadGeometry(payload.bytes, payload.format ?? "step"),
    ),
  });
}

// ── shape edits ───────────────────────────────────────────────────────────────

// The face/body ids of an edit were read off the store's tessellation of
// `source.bytes`, so the shape is reloaded from exactly those bytes first:
// whatever this worker last held is not trusted to match. The engine hands the
// edit back as STEP bytes and releases the pre-edit shape; the bytes are loaded
// straight away, so the reply carries both the new file and its view.
function handleShapeEdit(
  id: number,
  source: { bytes: Uint8Array; format: string },
  edit: () => { bytes: Uint8Array; bodySources?: number[] },
) {
  reloadForEdit(source.bytes, source.format);
  const result = edit();
  geometryLoaded = false;
  self.postMessage({
    id,
    ok: true,
    ...result,
    ...loadGeometry(result.bytes, "step"),
  });
}

function reloadForEdit(bytes: Uint8Array, format: string) {
  m().tessellate_step(
    bytes,
    JSON.stringify({ ...TESSELLATION_OPTIONS, format }),
  );
}

// A worker that a mesh or an edit left without the shape loads it again.
function loadGeometryOnce(bytes: Uint8Array, format: string): void {
  if (geometryLoaded) return;
  inStage("geometry_reload", () =>
    m().tessellate_step(
      bytes,
      JSON.stringify({ ...TESSELLATION_OPTIONS, format }),
    ),
  );
  geometryLoaded = true;
}

// ── volume_mesh ───────────────────────────────────────────────────────────────

// Ship this worker's Istanbul counters to the page. lib/volumeMesh calls restartWorker()
// (terminate) as soon as the volume_mesh response resolves, so counters left in
// the worker are destroyed before the coverage fixture can harvest them — the
// entire mesh-time auto-shell idealisation reported as unexecuted. Messages are
// delivered in post order, so calling this immediately BEFORE the task's result
// guarantees the page stashes the counters before it can terminate the worker.
// No-op unless the app was built with COVERAGE=1.
function flushCoverage(): void {
  const cov = (globalThis as { __coverage__?: unknown }).__coverage__;
  if (cov) self.postMessage({ __workerCoverage: cov });
}

// The checked sizes of a mesh request, or an error naming what is wrong.
function meshSizes(payload: VolumeMeshPayload): {
  maxElementSize: number;
  minSize: number;
} {
  const { maxElementSize } = payload;
  // Every mesh request states its size (KOF-432): a missing one is an error,
  // not a 20 mm mesh nobody asked for.
  if (maxElementSize === undefined)
    throw new Error(
      "volume_mesh: max_element_size is missing from the request",
    );

  // Floor the curvature-driven local element size at maxElementSize/10 by
  // default.  Without a floor, Netgen refines every fillet to ~radius/2
  // (elementspercurve) — on fillet-heavy CAD this produces >10x more
  // elements than the max size suggests and meshing takes minutes.
  const minSize = payload.minElementSize ?? maxElementSize / 10;

  // Any positive size is legal (KOF-222) — a 1 mm cube is meshed with 0.1 mm
  // elements. Zero, negative and NaN are not: Netgen's maxh would disable the
  // size field entirely and mesh for minutes before failing obscurely.
  if (!Number.isFinite(maxElementSize) || maxElementSize <= 0)
    throw new Error(
      `volume_mesh: max_element_size must be a positive number of mm, got ${maxElementSize}`,
    );
  if (!Number.isFinite(minSize) || minSize < 0 || minSize > maxElementSize)
    throw new Error(
      `volume_mesh: min_element_size must be between 0 and max_element_size (${maxElementSize} mm), got ${minSize}`,
    );
  return { maxElementSize, minSize };
}

// Every request names its mesher: C++ Netgen is not what a request
// that forgot to say gets. netgen-rs refuses what it cannot mesh up front.
function checkMesher(payload: VolumeMeshPayload): void {
  if (payload.mesher !== "netgen" && payload.mesher !== "netgen-rs")
    throw new Error(
      `volume_mesh: the mesher (netgen or netgen-rs) is missing from the request, got ${String(payload.mesher)}`,
    );
  if (payload.mesher === "netgen-rs") {
    if (!__KOFEM_FEATURE_FLAGS__)
      throw new Error(
        "volume_mesh: this build has no feature flags, so it cannot mesh with netgen-rs",
      );
    const refusal = netgenRsRefusal(payload);
    if (refusal !== null) throw new Error(refusal);
  }
}

async function handleVolumeMesh(
  id: number,
  payload: VolumeMeshPayload,
): Promise<void> {
  const { bytes } = payload;
  const { maxElementSize, minSize } = meshSizes(payload);
  checkMesher(payload);

  // A re-mesh runs in a fresh worker (the previous mesh tore this worker's
  // predecessor down), so the OCCT shape generate_fem_mesh needs is gone.
  // Reload it from the original STEP bytes first. This makes every mesh
  // reproduce the known-good import→mesh sequence — tessellate_step (loads
  // the shape) then generate_fem_mesh — rather than meshing twice inside one
  // Netgen-contaminated module.
  if (!geometryLoaded) {
    if (!bytes)
      throw new Error(
        "volume_mesh: no STEP geometry is loaded and no STEP bytes were provided to reload it — re-import the STEP file before meshing",
      );
    const { format } = payload;
    if (format === undefined)
      throw new Error(
        "volume_mesh: the format of the geometry bytes (step or iges) is missing from the request",
      );
    self.postMessage({
      id,
      log: "Reloading STEP geometry into the mesher…",
    });
    loadGeometryOnce(bytes, format);
  }

  if (payload.mesher === "netgen-rs") {
    if (!bytes)
      throw new Error(
        "volume_mesh: netgen-rs reads the STEP file itself, and the request carries no STEP bytes",
      );
    await meshVolumeWithNetgenRs(id, payload, bytes, maxElementSize, minSize);
    return;
  }

  // Bodies marked Shell: the engine builds each one's mid-surface from its CAD
  // faces where they pair (KOF-498) and meshes the rest as volumes.
  const shellBodyIds = new Set(payload.shellBodyIds ?? []);
  const shellOptions = shellMeshOptions(shellBodyIds);
  const opts = JSON.stringify({
    max_element_size: maxElementSize,
    min_element_size: minSize,
    ...shellOptions,
    ...(payload.solidMaxSizes
      ? { solid_max_sizes: payload.solidMaxSizes }
      : {}),
    ...(payload.faceMaxSizes && payload.faceMaxSizes.length > 0
      ? { face_max_sizes: payload.faceMaxSizes }
      : {}),
    ...NETGEN_OPTIONS,
  });

  // Use Netgen's native OCC mesher: reads the stored STEP geometry directly,
  // generates a proper FEM surface mesh respecting CAD topology (edges, faces,
  // feature lines), then fills the volume — all in one pass.
  self.postMessage({
    id,
    log: `Generating FEM mesh via Netgen OCC (element size: ${minSize}–${maxElementSize} mm)…`,
  });
  // Binary typed-array transfer (issue #166): flat Float64 coordinates and
  // Int32 index arrays straight from the WASM heap — no JSON string, no
  // JSON.parse. surfaceTriangles/surfaceFaceIds are in Netgen
  // surface-element order (NOT tet boundary order); surfaceFaceIds holds
  // the 1-based OCC face index per surface triangle.
  const dto = inStage("meshing", () => m().generate_fem_mesh(opts));
  if ("overlaps" in dto) {
    flushCoverage();
    self.postMessage({ id, ok: true, overlaps: dto.overlaps });
    return;
  }
  const nNodes = dto.vertices.length / 3;
  const nTets = dto.tetrahedra.length / 4;
  const shellRoutes = dto.shellRoutes ?? [];
  for (const route of shellRoutes)
    self.postMessage({ id, log: describeShellRoute(route) });

  self.postMessage({
    id,
    log: dto.midSurface
      ? `Mesh complete: ${nTets} tetrahedra, ${dto.midSurface.midFace.length} mid-surface triangles`
      : `Volume mesh complete: ${nNodes} nodes, ${nTets} tetrahedra`,
  });

  // Release OCCT shape + STEP bytes from the engine's WASM heap — they are no
  // longer needed once meshing is done.
  m().free_geometry_cache();
  geometryLoaded = false;

  const stored = storedMesh(dto, { ...payload, shellBodyIds }, (line) =>
    self.postMessage({ id, log: line }),
  );
  flushCoverage();
  self.postMessage({ id, ok: true, ...stored });
}

// The volume mesh by netgen-rs: the engine holds the shape only for
// its face numbering, which netgen-rs's faces are matched to.
async function meshVolumeWithNetgenRs(
  id: number,
  payload: VolumeMeshPayload,
  bytes: Uint8Array,
  maxElementSize: number,
  minSize: number,
): Promise<void> {
  self.postMessage({
    id,
    log: `Generating FEM mesh via netgen-rs (element size: ${minSize}–${maxElementSize} mm)…`,
  });
  const netgen = await inStageAsync("meshing", loadNetgenRs);
  const dto = inStage("meshing", () =>
    meshWithNetgenRs(netgen, m(), bytes, maxElementSize, minSize),
  );
  self.postMessage({
    id,
    log: `Volume mesh complete (netgen-rs): ${dto.vertices.length / 3} nodes, ${dto.tetrahedra.length / 4} tetrahedra`,
  });
  m().free_geometry_cache();
  geometryLoaded = false;
  const stored = storedMesh(
    dto,
    { ...payload, shellBodyIds: new Set() },
    (line) => self.postMessage({ id, log: line }),
  );
  flushCoverage();
  self.postMessage({ id, ok: true, ...stored });
}

// ── beam_bodies ───────────────────────────────────────────────────────────────

// beam_region runs no Netgen, so the worker needs no reset (KOF-552).
function handleBeamCheck(id: number, payload: BeamCheckPayload) {
  loadGeometryOnce(payload.bytes, payload.format);
  const check = checkBeamBody(m(), payload.body, payload.sharedFaces);
  self.postMessage({ id, ok: true, check });
}

// The section meshes run Netgen, so the caller resets the worker afterwards.
function handleBeamBodies(id: number, payload: BeamBodiesPayload) {
  loadGeometryOnce(payload.bytes, payload.format);
  const beams = inStage("meshing", () => meshBeamBodies(m(), payload.bodies));
  m().free_geometry_cache();
  geometryLoaded = false;
  flushCoverage();
  self.postMessage({ id, ok: true, beams: [...beams] });
}

// ── plane_basis ───────────────────────────────────────────────────────────────

// The 2D domain of the 2D bodies, meshed by Netgen as one (KOF-522): like volume_mesh, it
// runs on a freshly loaded shape and leaves a module the caller resets.
function handlePlaneBasis(id: number, payload: PlaneBasisPayload) {
  loadGeometryOnce(payload.bytes, payload.format);
  const mesh = inStage("meshing", () =>
    meshPlaneBasisBodies(m(), {
      bodies: payload.bodies,
      mesh: {
        max_element_size: payload.maxElementSize,
        min_element_size: payload.minElementSize,
        grading: NETGEN_OPTIONS.grading,
        elementsperedge: NETGEN_OPTIONS.elementsperedge,
        elementspercurve: NETGEN_OPTIONS.elementspercurve,
        optsteps_2d: NETGEN_OPTIONS.optsteps_2d,
        ...(payload.solidMaxSizes
          ? { solid_max_sizes: payload.solidMaxSizes }
          : {}),
        ...(payload.faceMaxSizes && payload.faceMaxSizes.length > 0
          ? { face_max_sizes: payload.faceMaxSizes }
          : {}),
      },
    }),
  );
  self.postMessage({
    id,
    log: `2D mesh of body ${payload.bodies.map((b) => b.body).join(", ")}: ${mesh.vertices.length / 3} nodes, ${mesh.triangles.length / 3} triangles`,
  });
  m().free_geometry_cache();
  geometryLoaded = false;
  flushCoverage();
  self.postMessage({ id, ok: true, mesh });
}

// ── solve ─────────────────────────────────────────────────────────────────────
//
// Each solve path's payload is built in src/lib/solve/* (pure, testable without
// a worker or WASM); the handlers below only call the engine and post results.

type SolveResultFields = {
  displacements: Float64Array;
  vonMises: Float64Array;
  stress: ElementStress;
  rotations?: Float64Array;
};

// One case's answer. Each path's reactions are summed in the solve's own
// numbering, before its result is mapped back to the store mesh (KOF-387).
// Only the solid path solves contact; the other paths have no contact result.
interface CaseAnswer extends SolveResultFields {
  reactions: ReactionSummary | null;
  contact: ContactResult | null;
  plane: PlaneResult | null;
  convergence?: Convergence;
}

// A model without shells holds one stress array on every surface: each buffer
// is transferred once.
const answerBuffers = ({
  displacements,
  vonMises,
  rotations,
  stress,
  contact,
  plane,
}: CaseAnswer) => [
  displacements.buffer,
  vonMises.buffer,
  ...(rotations ? [rotations.buffer] : []),
  ...SHELL_SURFACES.map((s) => stress[s].buffer),
  ...(contact
    ? [
        contact.pressure.buffer,
        contact.gap.buffer,
        contact.closed.buffer,
        contact.area.buffer,
      ]
    : []),
  ...(plane ? [plane.outOfPlane.buffer] : []),
];

// A request without load cases is answered with its result, one with them
// with `cases`.
function postSolveResult(
  id: number,
  payload: SolvePayload,
  answers: CaseAnswer[],
) {
  self.postMessage(
    {
      id,
      ok: true,
      ...(payload.loadCases === undefined
        ? onlyResult(answers)
        : { cases: answers }),
    },
    [...new Set(answers.flatMap(answerBuffers))],
  );
}

// The load cases of a solve request, each announced as { id, loadCase } when
// its solve starts; a request without them has one, its own loads.
function solveCasesOf(
  id: number,
  payload: SolvePayload,
): SolveCases<CaseLoads> {
  const { loadCases } = payload;
  if (loadCases === undefined)
    return oneCase(
      payload.kind === "plane"
        ? { loads: [], surfaceLoads: [], plane: payload.plane }
        : { loads: payload.loads, surfaceLoads: payload.surfaceLoads },
    );
  if (loadCases.length === 0)
    throw new Error("solve: a request with load cases needs at least one");
  return {
    count: loadCases.length,
    loads: (index) => loadCases[index],
    begin: (index) => self.postMessage({ id, loadCase: index }),
    of: inLoadCase,
  };
}

function logTo(id: number): StageLog {
  return withStageReport(
    (line) => self.postMessage({ id, log: line }),
    (stage) => postStage(id, stage),
  );
}

// The progress card's stage (KOF-540): { id, stageProgress }.
function postStage(id: number, stageProgress: StageProgress) {
  self.postMessage({ id, stageProgress });
}

// The Kirchhoff shell solve of a { mesh, matJson, bcsJson } payload, through
// the Rust module (KOF-306). The tests compare it with the stored results of
// the same payloads (tests/integration/shell-rust.test.mjs).
function solveShell(
  inputs: Parameters<typeof solveShellCasesInRust>[1],
  cases: SolveCases<string>,
  payload: VolumeSolvePayload,
  log: SolveLog,
  supports: SupportOwners,
) {
  return solveShellCasesInRust(
    { ShellModel },
    inputs,
    cases,
    payload.cgIterationLimit,
    onCgLimit,
    log,
    supports,
  );
}

// The result has the solid layout over the 2D model's own nodes and
// triangles: the store's mesh, whose nodes are the vertices, so a quadratic
// solve's midpoint displacements stay in the solve. Its reactions are in the
// model's x, y, z, one per BC group: planeLoadCase refuses a model with a
// group the plane cannot take, so the supports are the BC groups in order.
async function handlePlaneSolve(id: number, payload: PlaneSolvePayload) {
  const route = routePlane(payload);
  solvePreconditioner(
    requestedSolver(payload),
    route,
    modelAmgReason(payload),
    [],
  );
  const { plane } = payload;
  const log = logTo(id);
  const results = await solvePlaneCasesInRust(
    { PlaneModel, PlaneSettings },
    plane,
    mapCases(solveCasesOf(id, payload), ({ plane: input }) => {
      if (input === undefined)
        throw new Error("solve: a load case of a 2D model has no plane input");
      return input;
    }),
    payload.cgIterationLimit,
    onCgLimit,
    log,
  );
  log(
    `2D solve complete: ${results[0].translations.length / 3} node displacements, ` +
      `${results[0].vonMises.length} triangle stresses`,
  );
  postSolveResult(
    id,
    payload,
    results.map((result) => ({
      ...planeSolveResult(plane, result),
      reactions: result.reactions,
      contact: null,
    })),
  );
}

// Solve a pure-shell (all-CTRIA3) model with the Kirchhoff shell solver. The
// result matches the solid contract — three translations per node, one von
// Mises surface stress per element — so the store and viewport consume it
// unchanged. The DKT facet is linear and the shell solver applies no tie, so
// routeSolve refuses element order 2 and ties before this runs.
async function handleShellSolve(id: number, payload: VolumeSolvePayload) {
  const { nodes, elements } = payload;
  const { inputs, bcsUnder } = buildShellEngineModel(payload);

  self.postMessage({
    id,
    log: `Starting shell solve: ${nodes.length} nodes, ${elements.length} shell facets…`,
  });
  const results = await solveShell(
    inputs,
    mapCases(solveCasesOf(id, payload), bcsUnder),
    payload,
    logTo(id),
    payloadSupportOwners(payload),
  );

  self.postMessage({
    id,
    log: `Shell solve complete: ${results[0].displacements.length / 3} vertex displacements, ${results[0].von_mises.length} facet stresses`,
  });
  postSolveResult(
    id,
    payload,
    results.map((result) => ({
      displacements: result.displacements,
      vonMises: result.von_mises,
      stress: result.stress,
      reactions: result.reactions,
      contact: null,
      plane: null,
    })),
  );
}

// The mixed (solid + shell) Rust solve of the coupled assembler's inputs, with
// AMG when it was chosen and covers the model, otherwise the incomplete
// Cholesky preconditioner. The tests compare it with the stored results of the
// same inputs (tests/integration/coupled-rust.test.mjs).
function solveMixed(
  inputs: Parameters<typeof solveCoupledCasesInRust>[1],
  cases: SolveCases<MixedLoads>,
  payload: VolumeSolvePayload,
  log: SolveLog,
  supports: SupportOwners,
) {
  const preconditioner: MixedPreconditionerName =
    requestedSolver(payload) === "amg" && modelAmgReason(payload) === null
      ? "amg"
      : "incomplete-cholesky";
  return solveCoupledCasesInRust(
    { MixedModel, Couplings },
    inputs,
    cases,
    preconditioner,
    payload.cgIterationLimit,
    onCgLimit,
    log,
    supports,
  );
}

// Solve a hand-mixed shell+solid model through the Rust mixed solve, or an
// all-solid model carrying a surface-to-point coupling through the Rust solid
// solve (with the chosen preconditioner and element order), both on the same
// inputs. The mixed solve is linear tets + DKT facets: routeSolve refuses
// element order 2 on a model with shells, and an all-solid coupled model the
// Rust solid solve does not take.
async function handleMixedSolve(id: number, payload: VolumeSolvePayload) {
  const { inputs: inp, loadsUnder } = buildCoupledEngineModel(
    payload,
    logTo(id),
  );
  refuseUnheldBodies(coupledRigidBodyInput(payload, inp), payload);

  self.postMessage({
    id,
    log: `[mixed] ${inp.solidElements.length} solid tets (${inp.solidMaterialNames.join(", ")}), ${inp.shellElements.length} shell facets${inp.shellMaterialNames.length > 0 ? ` (${inp.shellMaterialNames.join(", ")})` : ""}${inp.beamElements.length > 0 ? `, ${inp.beamElements.length} beam elements` : ""} → ${inp.model.pool.length / 3} pool nodes, ${inp.couplingCount} couplings (${inp.declaredCouplings} declared)…`,
  });
  const order = elementOrderOf(payload);
  // Shells and beams solve in the Rust mixed model, an all-solid model with
  // couplings in the Rust solid solve.
  const mixed = inp.shellElements.length > 0 || inp.beamElements.length > 0;
  const reason = modelAmgReason(payload);
  if (!mixed && reason !== null) throw new Error(solidModelRefusal(reason));
  const supports = coupledSupportOwners(payload, inp.model);
  const cases = mapCases(solveCasesOf(id, payload), loadsUnder);
  const results = mixed
    ? await solveMixed(inp, cases, payload, logTo(id), supports)
    : await solveCoupledSolidCasesInRust(
        { ElasticModel, SolveOptions, Couplings },
        inp,
        cases,
        order,
        solidSolverMethod(payload),
        payload.cgIterationLimit,
        onCgLimit,
        logTo(id),
        supports,
      );
  const answers = results.map((result) => ({
    ...mapMixedResult(payload, inp.model, result),
    stress: mapMixedStress(payload, result),
    reactions: result.reactions,
    contact: null,
    plane: null,
  }));

  self.postMessage({
    id,
    log: `Mixed solve complete: ${answers[0].displacements.length / 3} vertex displacements, ${answers[0].vonMises.length} element stresses`,
  });
  postSolveResult(id, payload, answers);
}

// A body marked Shell: solve it as shells or fail loudly — never fall through
// to the all-solid path, which would silently ignore the choice (KOF-352).
// Coupled when the shell touches a solid body; a pure Kirchhoff shell when every
// body is Shell. prepareAutoShellSolve throws, naming the body and the reason,
// when neither applies.
async function handleAutoShellSolve(
  id: number,
  payload: VolumeSolvePayload,
  shellBodyIds: Set<number>,
): Promise<void> {
  // The auto-shell progress lines have always gone to the shared log (id 0).
  const log = logTo(0);
  const prepared = prepareAutoShellSolve(payload, shellBodyIds, log);
  refuseUnheldBodies(
    prepared.kind === "coupled"
      ? autoCoupledRigidBodyInput(prepared.solve)
      : pureShellRigidBodyInput(prepared.solve),
    payload,
  );
  const cases = solveCasesOf(id, payload);
  const answers =
    prepared.kind === "coupled"
      ? await solveAutoCoupled(prepared.solve, cases, payload, log)
      : await solvePureShell(prepared.solve, cases, payload, log);
  self.postMessage({
    id,
    log: `Shell solve complete: ${answers[0].displacements.length / 3} vertex displacements`,
  });
  postSolveResult(id, payload, answers);
}

async function solveAutoCoupled(
  solve: AutoCoupledSolve,
  cases: SolveCases<CaseLoads>,
  payload: VolumeSolvePayload,
  log: SolveLog,
): Promise<CaseAnswer[]> {
  const { elementOrder, bcsUnder, supports } = solve;
  const results = await solveMixed(
    solve,
    mapCases(cases, (loads) => ({ elementOrder, bcs: bcsUnder(loads) })),
    payload,
    log,
    supports,
  );
  return results.map((result) => ({
    ...solve.mapResult(result),
    stress: solve.mapStress(result),
    reactions: result.reactions,
    contact: null,
    plane: null,
  }));
}

async function solvePureShell(
  solve: PureShellSolve,
  cases: SolveCases<CaseLoads>,
  payload: VolumeSolvePayload,
  log: SolveLog,
): Promise<CaseAnswer[]> {
  const results = await solveShell(
    solve,
    mapCases(cases, solve.bcsUnder),
    payload,
    log,
    solve.supports,
  );
  return results.map((result) => ({
    ...solve.mapResult(result),
    stress: solve.mapStress(result),
    reactions: result.reactions,
    contact: null,
    plane: null,
  }));
}

// The solver the request asks for. The app always names one or null, for the
// first the model runs, which the Solve panel preselects (solverChoice); a
// request without it is refused rather than guessed, since they differ in
// method and speed.
function requestedSolver(payload: SolvePayload): Preconditioner {
  const method: unknown = payload.solverMethod;
  if (method === null)
    return solverChoice(
      null,
      routeSolve(payload),
      modelAmgReason(payload),
      payload.kind === "volume" ? payload.elements : [],
    ).selected.method;
  if (!isPreconditioner(method))
    throw new Error(
      `solve: solverMethod must be "amg", "gauss-seidel", "incomplete-cholesky" or null, got ${JSON.stringify(method)}`,
    );
  return method;
}

// The requested method of an all-solid solve, which has AMG and Gauss–Seidel;
// handleVolumeSolve has refused any other (solvePreconditioner).
function solidSolverMethod(payload: VolumeSolvePayload): SolverMethod {
  const method = requestedSolver(payload);
  if (!isSolverMethod(method))
    throw new Error(`solve: the all-solid solve has no ${method} method`);
  return method;
}

// All-solid static solve in Rust with the chosen preconditioner, with tie
// connections applied: node-merge ties welded, constraint ties eliminated.
// routeSolve has refused a model the Rust solver does not take.
async function handleSolidSolve(id: number, payload: VolumeSolvePayload) {
  const { nodes, elements } = payload;
  // FE polynomial order, chosen in the frontend (Solver settings). Order 2
  // (quadratic / second-order) adds edge-midpoint DOFs that resolve bending
  // and stress gradients far better than linear tets, which lock in bending
  // and smear stress concentrations to a single constant value per element
  // (issue #215), at the cost of a slower solve. The solver extends the
  // vertex Dirichlet BCs to the new edge DOFs so clamped/prescribed faces
  // stay fully constrained. Defaults to 1 (linear) when the payload omits it.
  const order = elementOrderOf(payload);
  const reason = modelAmgReason(payload);
  if (reason !== null) throw new Error(solidModelRefusal(reason));
  const constraintTies = constraintTieCount(payload.tieGroups);
  const tied = weldTies(
    nodes,
    elements,
    payload.tieGroups,
    logTo(id),
    constraintTies > 0
      ? tieWeighting(order, { MortarSurface, tieMortarWeights })
      : null,
  );
  const results = await solveSolidCasesInRust(
    {
      ElasticModel,
      SolveOptions,
      Ties,
      MasterFaces,
      ContactPairs,
      GeneralContactOptions,
      evaluateFieldExpression,
    },
    {
      ...payload,
      nodes: tied.solveNodes,
      elements: tied.tiedElements,
      constraintTies: tied.constraintTies,
    },
    solveCasesOf(id, payload),
    order,
    solidSolverMethod(payload),
    tied.vid,
    tied.vidTied,
    payload.cgIterationLimit,
    onCgLimit,
    logTo(id),
  );
  const answers = results.map((result) => ({
    ...result,
    displacements: expandTiedDisplacements(nodes, tied, result.displacements),
    plane: null,
  }));
  self.postMessage({
    id,
    log: `Solve complete: ${answers[0].displacements.length / 3} vertex displacements, ${answers[0].vonMises.length} element stresses`,
  });
  postSolveResult(id, payload, answers);
}

// Refuse a model whose supports leave a body free to slide or spin, naming
// the body and the motion, before the solve fails on it (KOF-388).
function refuseUnheldBodies(
  input: RigidBodyInput,
  model: Pick<SolveModel, "properties">,
): void {
  const message = unheldBodiesMessage(
    { freeRigidMotions },
    input,
    model.properties,
  );
  if (message !== null) throw new Error(message);
}

// The Solve panel's pre-check: the refusal the solve would make for a loose
// body, or null, on the model the route solves.
function rigidBodyCheck(model: SolveModel): string | null {
  switch (model.kind) {
    case "plane":
      return checkPlaneLoadCase({ PlaneModel, PlaneSettings }, model.plane);
    case "volume": {
      // The builders' progress lines are the solve's to report, not the check's.
      const quiet: SolveLog = () => undefined;
      let beams: VolumeSolveModel;
      try {
        beams = volumeModel(model);
      } catch (err) {
        if (err instanceof TieRefusal) return err.message;
        throw err;
      }
      return unheldBodiesMessage(
        { freeRigidMotions },
        routedRigidBodyInput(beams, routeVolume(beams), quiet),
        beams.properties,
      );
    }
    default:
      return unknownSolveModelKind("rigid-body check", model);
  }
}

async function handleSolve(id: number, payload: SolvePayload) {
  postStage(id, { stage: "assembling" });
  switch (payload.kind) {
    case "plane":
      await handlePlaneSolve(id, payload);
      return;
    case "volume":
      await handleVolumeSolve(id, payload);
      return;
    default:
      unknownSolveModelKind("solve", payload);
  }
}

// A tie that can tie nothing (tieRefusal), refused before any route builds
// the model's ties, which would fail on it without saying why (KOF-627).
class TieRefusal extends Error {}

// A volume model as every route takes it, for the solve and its pre-check:
// its ties checked, and its Beam bodies' sections and joints (KOF-552) from
// the Rust module, here in the worker that loads it.
function volumeModel<M extends VolumeSolveModel>(given: M): M {
  const refusal = tieRefusal(given.tieGroups ?? [], given.elements);
  if (refusal !== null) throw new TieRefusal(refusal);
  return withBeamModel(given);
}

// The route of a model and every load case of it. A load can refuse a route,
// never choose one, so the cases share the first one's.
async function routeCases(payload: VolumeSolvePayload): Promise<VolumeRoute> {
  const { loadCases } = payload;
  if (loadCases === undefined) return routeVolume(payload);
  const routes: VolumeRoute[] = [];
  for (const [index, { loads, surfaceLoads }] of loadCases.entries())
    routes.push(
      await inLoadCase(index, () =>
        routeVolume({ ...payload, loads, surfaceLoads }),
      ),
    );
  const [first] = routes;
  if (first === undefined)
    throw new Error("solve: a request with load cases needs at least one");
  return first;
}

async function handleVolumeSolve(id: number, given: VolumeSolvePayload) {
  const payload = volumeModel(given);
  const route = await routeCases(payload);
  solvePreconditioner(
    requestedSolver(payload),
    route,
    modelAmgReason(payload),
    payload.elements,
  );
  // The coupled and auto-shell routes check the model they build, where the
  // shells are joined to the solids (handleMixedSolve, handleAutoShellSolve).
  if (route.path === "solid" || route.path === "shell")
    refuseUnheldBodies(modelRigidBodyInput(payload), payload);
  switch (route.path) {
    case "shell":
      await handleShellSolve(id, payload);
      return;
    case "coupled":
      await handleMixedSolve(id, payload);
      return;
    case "auto-shell":
      await handleAutoShellSolve(id, payload, route.shellBodyIds);
      return;
    case "solid":
      await handleSolidSolve(id, payload);
      return;
    default: {
      // Compile-time exhaustiveness: a new route without a case fails to build.
      const unhandled: never = route;
      throw new Error(`solve: unhandled route ${JSON.stringify(unhandled)}`);
    }
  }
}

// ── Topology optimization (solid / shell / coupled → optimize_topology*) ──────

// The optimizer result the worker returns (TopOptRunResult), whichever design
// domain produced it. The density is one value per DESIGN element, in the
// canonical order the viewport's densityField expects — solid tets, then
// hexes, then shell facets (KOF-237).

// Live density streaming (KOF-240): the optimizer calls this synchronously from
// inside its loop with a fresh Float64Array copy of the design density (copied
// out of the WASM heap), so the buffer is ours to transfer. The final iteration
// is always streamed, so the last progress message carries exactly the density
// the result then returns. The level set, a fresh copy too, is transferred
// with it.
function densityStreamer(id: number): OnDensity {
  return (it, density, design) => {
    const transfer = [density.buffer];
    if (design.levelSet) transfer.push(design.levelSet.buffer);
    self.postMessage({ id, progress: { it, density, ...design } }, transfer);
  };
}

function postDensityResult(id: number, result: TopOptRunResult) {
  self.postMessage({
    id,
    log: `Topology optimization complete: ${result.density.length} element densities over ${result.history.length} iteration(s), ${result.converged ? "converged" : "not converged — stopped at the iteration limit"}`,
  });
  // The level set (method "level_set") is one value per vertex; the solid
  // path indexes vertices in payload node order (buildVertexIndexer), so it
  // arrives aligned with the store's `nodes` array.
  const transfer = [result.density.buffer];
  if (result.levelSet) transfer.push(result.levelSet.buffer);
  self.postMessage(
    {
      id,
      ok: true,
      density: result.density,
      levelSet: result.levelSet,
      history: result.history,
      converged: result.converged,
      iterations: result.iterations,
      lengthScale: result.lengthScale,
      fullCompliance: result.fullCompliance,
      loadPathBroken: result.loadPathBroken,
    },
    transfer,
  );
}

// SIMP / level-set topology optimization (KOF-226 epic, ADR-0002). The design
// domain follows the element mix, exactly as the static solve routes
// (routeTopOpt). SIMP and the level-set method run in Rust (topOptRust.ts), one
// iteration per call. Both stream "[topopt] it N: …" progress lines over the
// log channel the solve uses, and the design density per iteration as { id,
// progress: { it, density } } messages (KOF-240) so the viewport can draw the
// shape emerging.
//
// Cancellation is owned by the worker lifecycle, exactly as meshing is: the
// optimization runs synchronously in the worker, so the app cancels it by
// calling resetWorker() (terminate), which discards the in-flight run. The
// app keeps the last streamed design, marked as cancelled (KOF-629).
function handleTopOpt(id: number, payload: TopOptPayload) {
  postDensityResult(
    id,
    onTopologyRun(
      id,
      payload,
      finishOptimization(payload.settings, logTo(id), densityStreamer(id)),
      (domain, elementCount) =>
        self.postMessage({
          id,
          log: topOptStartLog(payload, elementCount, domain),
        }),
    ),
  );
}

// The minimum-volume starting limit (KOF-629): the optimization's run,
// measured without a step.
function handleFullPartCompliance(id: number, payload: TopOptPayload) {
  const compliance = onTopologyRun(id, payload, (run) => run.fullCompliance());
  self.postMessage({ id, ok: true, compliance });
}

// The load-path check of a design from a file that does not record it
// (KOF-671).
function handleLoadPathCheck(id: number, payload: LoadPathCheckPayload) {
  const check = onTopologyRun(id, payload, checkLoadPath(payload.density));
  self.postMessage({ id, ok: true, ...check });
}

// Build the topology run of the payload's design domain (routeTopOpt), tell
// `announce` its domain and element count, and `finish` it.
function onTopologyRun<R>(
  id: number,
  payload: TopOptPayload,
  finish: FinishRun<R>,
  announce?: (domain: TopOptDomain, elementCount: number) => void,
): R {
  const domain = routeTopOpt(payload);
  const log = logTo(id);
  const startLog = (elementCount: number) => announce?.(domain, elementCount);

  if (domain === "plane") {
    // The 2D load case refuses a part its supports leave free in the plane,
    // as the 2D solve does (planeRust.ts); routeTopOpt has checked the input.
    const plane = planeTopologyInput(payload);
    startLog(plane.mesh.triangles.length / 3);
    return planeTopologyRun(
      { PlaneModel, PlaneSettings, TopologySettings, TopologyRun, LoadCases },
      plane,
      payload.settings,
      log,
      finish,
    );
  }
  if (domain !== "coupled")
    refuseUnheldBodies(modelRigidBodyInput(payload), payload);
  if (domain === "shell") {
    // SIMP on the shell domain takes the shell solve's inputs (KOF-310);
    // routeTopOpt has refused the level-set method.
    const inputs = shellTopologyInputs(payload);
    startLog(payload.elements.length);
    return shellTopologyRun(
      { ShellModel, TopologySettings, TopologyRun, LoadCases },
      inputs,
      payload.settings,
      log,
      keepSolidAtVertices(payload),
      finish,
    );
  }
  if (domain === "coupled") {
    const inp = coupledTopologyInputs(payload, log);
    refuseUnheldBodies(coupledRigidBodyInput(payload, inp), payload);
    startLog(inp.solidElements.length + inp.shellElements.length);
    return coupledTopologyRun(
      { MixedModel, Couplings, TopologySettings, TopologyRun, LoadCases },
      inp,
      payload.settings,
      log,
      keepSolidAtPool(payload, inp.model.poolOfVertex),
      finish,
    );
  }
  // SIMP and the level-set method on a solid design domain run in Rust
  // too (KOF-358). routeTopOpt has refused a tied model already.
  startLog(payload.elements.length);
  return solidTopologyRun(
    { ElasticModel, TopologySettings, TopologyRun, LoadCases },
    payload,
    log,
    finish,
  );
}

// ── test_generate_fem_mesh ────────────────────────────────────────────────────

// Smoke test for the production OCC meshing path. Requires tessellate_step
// to have been called first so the STEP geometry is loaded in WASM memory.
function handleTestGenerateFemMesh(id: number) {
  const t0 = Date.now();
  const opts = JSON.stringify({
    max_element_size: 20.0,
    min_element_size: 2.0,
    grading: 0.3,
    second_order: false,
    elementsperedge: 2.0,
    elementspercurve: 2.0,
    optsteps_2d: 0,
    optsteps_3d: 0,
  });
  const dto = m().generate_fem_mesh(opts);
  if ("overlaps" in dto)
    throw new Error(
      `test_generate_fem_mesh: the surface mesh overlaps itself in ${dto.overlaps.length} places`,
    );
  self.postMessage({
    id,
    ok: true,
    nodes: dto.vertices.length / 3,
    elements: dto.tetrahedra.length / 4,
    durationMs: Date.now() - t0,
  });
}

// ── Message handler ───────────────────────────────────────────────────────────

interface WorkerRequest {
  id: number;
  type: string;
  payload: unknown;
  // The app's language; absent from a CG continuation, which goes on in the
  // language of the solve it continues.
  locale?: Locale;
}

interface CgContinuationReply {
  requestId: number;
  extraIterations: number;
}

function handleCgReply(id: number, payload: CgContinuationReply): void {
  if (id !== activeTask || !cgReply || cgReply.requestId !== payload.requestId)
    return;
  const { resolve } = cgReply;
  cgReply = null;
  resolve(payload.extraIterations);
}

// Synchronous operations stay synchronous, including requests queued behind
// ensureInit(). Only a solve retains task ownership across an async pause.
function dispatchRequest({
  id,
  type,
  payload,
}: WorkerRequest): Promise<void> | null {
  switch (type) {
    case "init":
      self.postMessage({ id, ok: true });
      return null;
    case "parse_step":
      handleParseStep(id, payload as ParseStepPayload);
      return null;
    case "split_geometry":
      {
        const { split } = payload as SplitGeometryPayload;
        handleShapeEdit(id, payload as SplitGeometryPayload, () =>
          m().split_geometry(JSON.stringify(split)),
        );
      }
      return null;
    case "boolean_geometry":
      {
        const { boolean } = payload as BooleanGeometryPayload;
        handleShapeEdit(id, payload as BooleanGeometryPayload, () =>
          m().boolean_geometry(JSON.stringify(boolean)),
        );
      }
      return null;
    case "repair_hinges":
      {
        const { repair } = payload as RepairHingesPayload;
        handleShapeEdit(id, payload as RepairHingesPayload, () =>
          m().repair_hinges(JSON.stringify(repair)),
        );
      }
      return null;
    case "split_cone_tips":
      {
        const { faceIds } = payload as SplitConeTipsPayload;
        handleShapeEdit(id, payload as SplitConeTipsPayload, () =>
          m().split_cone_tips(JSON.stringify({ faceIds })),
        );
      }
      return null;
    case "repair_faces":
      {
        const { faceIds, maxWidth } = payload as RepairFacesPayload;
        handleShapeEdit(id, payload as RepairFacesPayload, () =>
          m().repair_faces(JSON.stringify({ faceIds, maxWidth })),
        );
      }
      return null;
    case "close_gaps":
      {
        const { maxGap } = payload as CloseGapsPayload;
        handleShapeEdit(id, payload as CloseGapsPayload, () =>
          m().close_gaps(JSON.stringify({ maxGap })),
        );
      }
      return null;
    case "volume_mesh":
      return handleVolumeMesh(id, payload as VolumeMeshPayload);
    case "plane_basis":
      handlePlaneBasis(id, payload as PlaneBasisPayload);
      return null;
    case "beam_check":
      handleBeamCheck(id, payload as BeamCheckPayload);
      return null;
    case "beam_bodies":
      handleBeamBodies(id, payload as BeamBodiesPayload);
      return null;
    case "solve":
      return inStageAsync("solving", () =>
        handleSolve(id, payload as SolvePayload),
      );
    case "thin_wall_check":
      self.postMessage({
        id,
        ok: true,
        findings: thinWallFindings(payload as ThinWallCheckInput),
      });
      return null;
    case "rigid_body_check":
      self.postMessage({
        id,
        ok: true,
        message: rigidBodyCheck(payload as SolveModel),
      });
      return null;
    case "optimize_topology":
      inStage("solving", () => handleTopOpt(id, payload as TopOptPayload));
      return null;
    case "full_part_compliance":
      inStage("solving", () =>
        handleFullPartCompliance(id, payload as TopOptPayload),
      );
      return null;
    case "check_load_path":
      inStage("solving", () =>
        handleLoadPathCheck(id, payload as LoadPathCheckPayload),
      );
      return null;
    case "test_generate_fem_mesh":
      handleTestGenerateFemMesh(id);
      return null;
    default:
      throw new Error(`Unknown worker message type: ${type}`);
  }
}

function isWasmTrap(err: unknown): boolean {
  if (!(err instanceof Error) || err.name !== "RuntimeError") return false;
  return [
    "memory access out of bounds",
    "integer overflow",
    "integer divide by zero",
    "unreachable",
    "null function or function signature mismatch",
    "table index is out of bounds",
  ].some((message) => err.message.includes(message));
}

// The steps that call the Rust module only, never the C++ engine, so a
// WebAssembly trap in them is the Rust module's (KOF-454).
const RUST_STAGES: readonly FailureStage[] = ["shell_idealisation", "solving"];

function reportTaskError(id: number, type: string, failure: unknown): void {
  const { stage, error: failed } = splitStage(failure);
  const { loadCase, error: raw } = splitLoadCase(failed);
  const err =
    stage !== null && RUST_STAGES.includes(stage)
      ? explainRustFailure(raw, takePanicMessage)
      : raw;
  const trap = isWasmTrap(err);
  // An explained Rust failure is written for the user; its trap and stack go
  // to the console only.
  const explained = err !== raw && err instanceof Error;
  const detail =
    err instanceof EngineLoadError
      ? `The solver engine failed to load: ${err.message} Retry from the status bar.`
      : explained
        ? err.message
        : errorSummary(err, exceptionDecoder());
  const errorMessage = trap
    ? `WASM trap (code bug, not OOM): ${detail}`
    : detail;
  console.error(
    trap
      ? `[solver.worker] WASM trap in ${type}:`
      : `[solver.worker] ${type} failed:`,
    explained ? `${detail}\n${describeTaskError(raw)}` : describeTaskError(err),
  );
  const rustClass = rustFailureClass(err);
  self.postMessage({
    id,
    ok: false,
    error: errorMessage,
    english: inEnglish(errorMessage),
    ...(stage === null ? {} : { stage }),
    ...(loadCase === null ? {} : { loadCase }),
    ...(rustClass === null
      ? {}
      : {
          failureClass: rustClass.category,
          numericalReason: rustClass.reason,
        }),
  });
}

// The worker translates in the language the request was sent in, once that
// language's text has arrived (KOF-471).
async function speak(locale: Locale | undefined): Promise<void> {
  if (locale === undefined) return;
  await loadLocale(locale);
  useLocaleStore.setState({ locale });
}

const inTurn = serialTasks();

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  // Asyncify has suspended WASM. Only its matching decision may resume it;
  // no other request may enter the engine while its C++ stack is retained.
  if (event.data.type === "cg_continue") {
    handleCgReply(event.data.id, event.data.payload as CgContinuationReply);
    return;
  }
  inTurn(() => handleRequest(event.data));
};

async function handleRequest(request: WorkerRequest): Promise<void> {
  const { id, type, locale } = request;
  try {
    // The engine loads while the request's language arrives; nothing is
    // translated before both have settled.
    const [engine, language] = await Promise.allSettled([
      ensureInit(),
      speak(locale),
    ]);
    if (language.status === "rejected") throw language.reason;
    if (engine.status === "rejected") throw engine.reason;
    activeTask = id;
    const operation = dispatchRequest(request);
    if (operation !== null) await operation;
  } catch (err) {
    reportTaskError(id, type, err);
  } finally {
    activeTask = null;
    cgReply = null;
    flushCoverage();
  }
}
