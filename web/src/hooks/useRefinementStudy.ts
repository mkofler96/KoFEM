// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mesh refinement study (KOF-401): one click solves the static case on the
// current mesh and on ever finer meshes (by default √2 and 2 times finer; the
// levels and the ratio are the study's settings, KOF-424), so the user sees
// whether the result still depends on the mesh. Each level meshes exactly as
// the Mesh button would (lib/volumeMesh) and solves exactly as the Solve button
// would (lib/solve/payload); the supports, loads and couplings follow their CAD
// faces onto each mesh. The model ends on the finest mesh with its result; the
// Mesh settings stay as the user typed them.

import type { ElementStress } from "../lib/stressFields";
import { useMemo } from "react";
import { useModelStore, type ModelState } from "../store/modelStore";
import type { MeshSizes } from "../store/geometrySlice";
import type {
  RefinementLevelSnapshot,
  RefinementStudyRun,
} from "../store/studySlice";
import {
  assessConvergence,
  levelSizes,
  checkLevelDisplacement,
  checkLevelMaterials,
  nextLevelNodes,
  nodeBudget,
  parseRefinementSettings,
  solverNodes,
  sizeLabel,
  studyFingerprint,
  STUDY_NODE_BUDGET,
  type RefinementSettings,
  type StudyLevel,
} from "../lib/refinementStudy";
import {
  applyVolumeMesh,
  parseMeshSizes,
  runVolumeMesh,
} from "../lib/volumeMesh";
import { solvePayload } from "../lib/solve/payload";
import { carryGroupsToMesh } from "../lib/remeshGroups";
import { modelShellRim } from "../lib/shellRim";
import { shellFaceNodes } from "../lib/cadShell";
import { computeResultRange } from "../lib/resultField";
import { sendToWorker } from "../workers/sharedWorker";
import { WorkerResetError } from "../lib/workerError";
import { intlTag, tr, useLocale } from "../i18n/useLocale";
import { studiesMessages } from "../i18n/messages/studies";
import { planeMessages } from "../i18n/messages/plane";
import { planeBodies } from "../lib/planeModel";
import { meshMeanEdgeLength } from "../lib/meshStatistics";
import { extrapolateZeroSize } from "../lib/zeroSizeExtrapolation";
import { loadFemModule } from "../lib/femModule";
import { cancelRun } from "../workers/cancelRun";

// The study runs the user cancelled, as against ones New analysis ended.
const cancelledRuns = new Set<number>();

/**
 * Stop the running study (KOF-630). The mesh or solve it is in is one call in
 * the solver worker, so the worker is ended with it; the study then leaves
 * the model on the last level it finished.
 */
export function cancelRefinementStudy(): void {
  const { activeRun } = useModelStore.getState();
  if (activeRun === null || activeRun.kind !== "study") return;
  cancelledRuns.add(activeRun.id);
  cancelRun("study");
}

type StudySource = Pick<
  ModelState,
  | "stepBytes"
  | "stepSurface"
  | "nodes"
  | "elements"
  | "surfaceTriangles"
  | "surfaceFaceIds"
  | "midSurfaceLinks"
  | "bcGroups"
  | "loadGroups"
  | "tieGroups"
  | "contactGroups"
  | "couplingGroups"
  | "meshSizes"
  | "maxElementSize"
  | "minElementSize"
  | "properties"
  | "faceSizes"
>;

// The sizes of the first level, and whether the current mesh is that level.
// A mesh made in this session, or opened from a file that records its sizes,
// is level 0 as it is. A file that does not record them leaves level 0 to be
// meshed at the Mesh settings.
function studyBase(s: StudySource): { sizes: MeshSizes; remesh: boolean } {
  if (s.meshSizes !== null) return { sizes: s.meshSizes, remesh: false };
  return {
    sizes: parseMeshSizes(
      s.maxElementSize,
      s.minElementSize,
      s.properties,
      s.faceSizes,
    ),
    remesh: true,
  };
}

// Why the study cannot run on this model, or null. Checked before anything is
// re-meshed: a group that cannot follow onto a new mesh would be lost.
export function refinementRefusal(s: StudySource): string | null {
  if (s.nodes.length === 0) return null; // the solve checks say "mesh first"
  if (s.stepBytes === null) return tr(studiesMessages).noGeometry;
  // Each level is a volume mesh (runVolumeMesh); a 2D model's is not.
  if (planeBodies(s.properties).length > 0)
    return tr(planeMessages).studyRefusal;
  // Carry the groups onto the mesh they are on: what does not come across
  // here cannot come across to a finer mesh either.
  const carried = carryGroupsToMesh(
    {
      bcGroups: s.bcGroups,
      loadGroups: s.loadGroups,
      tieGroups: s.tieGroups,
      couplingGroups: s.couplingGroups,
      contactGroups: s.contactGroups,
    },
    s.surfaceTriangles,
    s.surfaceFaceIds,
    new Set(s.nodes.map((n) => n.id)),
    modelShellRim(
      {
        nodes: s.nodes,
        elements: s.elements,
        surfaceTriangles: s.surfaceTriangles,
        surfaceFaceIds: s.surfaceFaceIds,
        midSurfaceLinks: s.midSurfaceLinks,
      },
      s.stepSurface,
    ).nodesByFace,
    s.midSurfaceLinks
      ? shellFaceNodes(s.midSurfaceLinks, s.elements)
      : new Map(),
    s.elements,
  );
  if (carried.dropped.length > 0)
    return tr(studiesMessages).notFaces(carried.dropped.join("; "));
  try {
    studyBase(s);
  } catch (err) {
    if (!(err instanceof Error)) throw err;
    return err.message;
  }
  return null;
}

// The max element size of each level the settings plan.
function plannedMaxSizes(
  base: MeshSizes,
  settings: RefinementSettings,
): number[] {
  return Array.from(
    { length: settings.levels },
    (_, k) => levelSizes(base, k, settings.ratio).max,
  );
}

// Supports, loads, tie surfaces and coupled surfaces: a re-mesh that loses one
// changes the model.
function entryCount(s: StudySource): number {
  return (
    s.bcGroups.reduce((n, g) => n + g.faces.length, 0) +
    s.loadGroups.reduce((n, g) => n + g.faces.length, 0) +
    s.tieGroups.reduce((n, t) => n + t.facesA.length + t.facesB.length, 0) +
    s.contactGroups.reduce((n, c) => n + c.facesA.length + c.facesB.length, 0) +
    s.couplingGroups.reduce((n, c) => n + c.faces.length, 0)
  );
}

function levelSnapshot(s: ModelState): RefinementLevelSnapshot {
  return {
    nodes: s.nodes,
    elements: s.elements,
    properties: s.properties,
    surfaceTriangles: s.surfaceTriangles,
    surfaceFaceIds: s.surfaceFaceIds,
    midSurfaceLinks: s.midSurfaceLinks,
    shellRoutes: s.shellRoutes,
    meshSizes: s.meshSizes,
    meshSuppressedIds: s.meshSuppressedIds,
    meshRemovedInterfaceIds: s.meshRemovedInterfaceIds,
    bcGroups: s.bcGroups,
    loadGroups: s.loadGroups,
    tieGroups: s.tieGroups,
    contactGroups: s.contactGroups,
    couplingGroups: s.couplingGroups,
    constraints: s.constraints,
    loads: s.loads,
    surfaceLoads: s.surfaceLoads,
    result: s.result,
  };
}

function levelMetrics(s: ModelState, sizes: MeshSizes): StudyLevel {
  if (s.result === null)
    throw new Error("The level's solve stored no result to measure");
  const disp = computeResultRange(
    s.result,
    "Displacement (magnitude)",
    s.nodes,
    s.elements,
    s.properties,
    s.shellSurface,
    s.resultAveraging,
  );
  if (disp === null)
    throw new Error("The level's solve returned no displacement to measure");
  const vm = computeResultRange(
    s.result,
    "Von Mises stress",
    s.nodes,
    s.elements,
    s.properties,
    s.shellSurface,
    s.resultAveraging,
  );
  return {
    sizes,
    meanEdgeLength: meshMeanEdgeLength(s.nodes, s.elements),
    nodes: s.nodes.length,
    elements: s.elements.length,
    maxDisplacement: disp.max,
    maxVonMises: vm === null ? null : vm.max,
  };
}

export function useRefinementStudy() {
  const run = useModelStore((s) => s.refinementStudy);
  const stepBytes = useModelStore((s) => s.stepBytes);
  const stepSurface = useModelStore((s) => s.stepSurface);
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const surfaceTriangles = useModelStore((s) => s.surfaceTriangles);
  const surfaceFaceIds = useModelStore((s) => s.surfaceFaceIds);
  const midSurfaceLinks = useModelStore((s) => s.midSurfaceLinks);
  const bcGroups = useModelStore((s) => s.bcGroups);
  const loadGroups = useModelStore((s) => s.loadGroups);
  const tieGroups = useModelStore((s) => s.tieGroups);
  const contactGroups = useModelStore((s) => s.contactGroups);
  const couplingGroups = useModelStore((s) => s.couplingGroups);
  const meshSizes = useModelStore((s) => s.meshSizes);
  const maxElementSize = useModelStore((s) => s.maxElementSize);
  const minElementSize = useModelStore((s) => s.minElementSize);
  const properties = useModelStore((s) => s.properties);
  const faceSizes = useModelStore((s) => s.faceSizes);
  const refinementInput = useModelStore((s) => s.refinementInput);

  const source: StudySource = useMemo(
    () => ({
      stepBytes,
      stepSurface,
      nodes,
      elements,
      surfaceTriangles,
      surfaceFaceIds,
      midSurfaceLinks,
      bcGroups,
      loadGroups,
      tieGroups,
      contactGroups,
      couplingGroups,
      meshSizes,
      maxElementSize,
      minElementSize,
      properties,
      faceSizes,
    }),
    [
      stepBytes,
      stepSurface,
      nodes,
      elements,
      surfaceTriangles,
      surfaceFaceIds,
      midSurfaceLinks,
      bcGroups,
      loadGroups,
      tieGroups,
      contactGroups,
      couplingGroups,
      meshSizes,
      maxElementSize,
      minElementSize,
      properties,
      faceSizes,
    ],
  );
  const locale = useLocale();
  const refusal = useMemo(() => refinementRefusal(source), [source, locale]);
  const { settings, errors } = useMemo(
    () => parseRefinementSettings(refinementInput),
    [refinementInput, locale],
  );
  // The sizes the levels will mesh at, for the hint under the button.
  const plannedSizes = useMemo(() => {
    if (refusal !== null || settings === null || nodes.length === 0)
      return null;
    const { sizes } = studyBase(source);
    return plannedMaxSizes(sizes, settings);
  }, [refusal, settings, source, nodes.length]);

  async function start(): Promise<void> {
    const get = useModelStore.getState;
    const s0 = get();
    const refused = refinementRefusal(s0);
    if (refused !== null) throw new Error(refused);
    if (s0.stepBytes === null)
      throw new Error("The study needs the geometry to re-mesh");
    const stepBytes = s0.stepBytes;
    const parsed = parseRefinementSettings(s0.refinementInput);
    if (parsed.settings === null)
      throw new Error(
        tr(studiesMessages).settingsInvalid(
          Object.values(parsed.errors).join(" "),
        ),
      );
    const settings = parsed.settings;
    const { sizes: base, remesh } = studyBase(s0);
    // The editors stay open while the study runs: a level solved after an
    // edit would mix two models into one verdict, so the study stops instead.
    const fingerprint = studyFingerprint(s0);
    const assertUnchanged = () => {
      if (studyFingerprint(get()) !== fingerprint)
        throw new Error(tr(studiesMessages).modelChanged);
    };

    // Where a cancel leaves the model when no level has finished yet.
    const unstudied = levelSnapshot(s0);
    const run = s0.beginRun("study");
    if (run === null) return;
    // Over before its end: New analysis took its model away.
    const assertActive = () => {
      if (!get().runIsActive(run)) throw new WorkerResetError();
    };
    let current: RefinementStudyRun = {
      status: "running",
      settings,
      step: null,
      phase: null,
      plannedSizes: plannedMaxSizes(base, settings),
      levels: [],
      assessment: null,
      snapshots: [],
      fingerprint,
      stopNote: null,
      error: null,
    };
    const publish = (patch: Partial<RefinementStudyRun>) => {
      current = { ...current, ...patch };
      get().setRefinementStudy(current);
    };
    publish({});
    // Straight to the result: the chart fills the centre and the levels land
    // on the right as they finish.
    get().showRefinementResult();
    try {
      await loadFemModule();
      assertActive();
      for (let k = 0; k < settings.levels; k++) {
        const sizes = levelSizes(base, k, settings.ratio);
        const text = tr(studiesMessages);
        const label = text.levelOf(k + 1, settings.levels);
        const previous = current.levels[current.levels.length - 1];
        if (previous !== undefined) {
          const model = get();
          const shellOnly = model.elements.every((e) => e.type === "CTRIA3");
          const estimate = solverNodes(
            nextLevelNodes(previous.nodes, shellOnly ? 2 : 3, settings.ratio),
            model.elementOrder,
          );
          if (estimate > STUDY_NODE_BUDGET) {
            const note = text.tooManyNodes(
              sizeLabel(sizes.max),
              Math.round(estimate).toLocaleString(intlTag()),
              STUDY_NODE_BUDGET.toLocaleString(intlTag()),
            );
            if (current.levels.length < 2) throw new Error(text.coarsen(note));
            publish({
              stopNote: text.stoppedAfter(current.levels.length, note),
            });
            break;
          }
        }
        assertUnchanged();
        if (k > 0 || remesh) {
          publish({
            step: text.meshingAt(label, sizeLabel(sizes.max)),
            phase: "meshing",
          });
          const reply = await runVolumeMesh({
            stepBytes,
            geometryFormat: get().geometryFormat,
            properties: get().properties,
            interfaces: get().interfaces,
            sizes,
            log: "solve",
          });
          assertActive();
          if (reply.kind === "overlaps") {
            get().setMeshOverlaps(reply.overlaps);
            throw new Error(text.overlaps(sizeLabel(sizes.max)));
          }
          // The mesh made can be larger than estimated: one over the budget
          // is not solved, and the model stays on the level before.
          const budget = nodeBudget(
            reply.mesh.nodes.length,
            get().elementOrder,
            current.levels.length,
          );
          if (budget.kind !== "within") {
            const note = text.meshTooLarge(
              sizeLabel(sizes.max),
              budget.nodes.toLocaleString(intlTag()),
              STUDY_NODE_BUDGET.toLocaleString(intlTag()),
            );
            if (budget.kind === "refuse") throw new Error(text.coarsen(note));
            publish({
              stopNote: text.stoppedAfter(current.levels.length, note),
            });
            break;
          }
          const before = entryCount(get());
          applyVolumeMesh(get().applyMeshResult, reply.mesh, sizes);
          if (entryCount(get()) !== before)
            throw new Error(
              `${text.groupsLost(sizeLabel(sizes.max))} ${get().remeshNotice ?? ""}`.trim(),
            );
          checkLevelMaterials(get().properties, sizes.max);
        }
        const model = get();
        publish({
          step: text.solvingNodes(
            label,
            model.nodes.length.toLocaleString(intlTag()),
          ),
          phase: "solving",
        });
        const { displacements, vonMises, stress, rotations } =
          await sendToWorker<{
            displacements: Float64Array;
            vonMises: Float64Array;
            stress: ElementStress;
            rotations?: Float64Array;
          }>("solve", solvePayload(model), "solve");
        assertActive();
        assertUnchanged();
        get().setResult({ displacements, vonMises, stress, rotations });
        const level = levelMetrics(get(), sizes);
        checkLevelDisplacement(level.maxDisplacement, sizes.max);
        const levels = [...current.levels, level];
        publish({
          levels,
          assessment:
            levels.length < 2
              ? null
              : assessConvergence(
                  levels,
                  settings.tolerance,
                  extrapolateZeroSize,
                ),
          snapshots: [...current.snapshots, levelSnapshot(get())],
        });
      }
      publish({ status: "done", step: null, phase: null });
    } catch (err) {
      if (!get().runIsActive(run)) {
        if (cancelledRuns.delete(run)) {
          get().restoreRefinementSnapshot(
            current.snapshots.at(-1) ?? unstudied,
          );
          publish({
            status: "done",
            step: null,
            phase: null,
            stopNote: tr(studiesMessages).cancelledAfter(current.levels.length),
          });
        }
        return;
      }
      console.error("[refinement study] failed:", err);
      publish({
        status: "failed",
        step: null,
        phase: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      get().endRun(run);
    }
  }

  return { run, refusal, settingsErrors: errors, plannedSizes, start };
}
