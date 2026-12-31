// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { useState } from "react";
import { useModelStore } from "../store/modelStore";
import type { SplitMode, StepTessellation } from "../store/modelStore";
import { resetWorker, sendToWorker } from "../workers/sharedWorker";
import { isCadBody } from "../store/geometrySlice";
import { parseStored } from "../i18n/numbers";
import { track, workflowParams, type DefectKind } from "../lib/analytics";
import { openDefect } from "../lib/geometryDefect";
import { booleanBodySources } from "../lib/booleanBodies";
import type { RepairHingesOptions } from "../wasm/pkg/kofem_wasm";
import type { CadFaceProperties } from "../lib/cadFaceProperties";
import { runningText } from "./useRunGate";
import { tr } from "../i18n/useLocale";
import { geometryMessages } from "../i18n/messages/geometry";

export type SplitAxis = "x" | "y" | "z";

export type BooleanOp = "union" | "subtract" | "intersect";

type EditReply = Required<StepTessellation> & {
  bytes: Uint8Array;
  bodyCount: number;
  cadFaces: CadFaceProperties[];
};

// The worker requests that edit the geometry.
type GeometryEdit =
  | "split_geometry"
  | "boolean_geometry"
  | "repair_hinges"
  | "split_cone_tips"
  | "repair_faces"
  | "close_gaps";

// The edits that repair a defect which kept the part from meshing. The one
// close_gaps repairs depends on the part (openDefect).
const REPAIRED_DEFECT: Partial<Record<GeometryEdit, DefectKind>> = {
  repair_hinges: "hinge",
  split_cone_tips: "cone",
  repair_faces: "unmeshed_face",
};

const AXIS_NORMAL: Record<SplitAxis, [number, number, number]> = {
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

// The cut as the engine takes it: an axis-aligned plane `axis = position`.
export function splitPlane(
  axis: SplitAxis,
  position: number,
): { origin: [number, number, number]; normal: [number, number, number] } {
  const normal = AXIS_NORMAL[axis];
  return {
    origin: [normal[0] * position, normal[1] * position, normal[2] * position],
    normal,
  };
}

// Geometry editing (the split tool, Booleans): sends the current file and the
// edit to the worker and swaps the edited file in. Owns the in-flight flag; the
// error of the last attempt is store state (splitError), so it outlives the
// panel that started the edit.
export function useGeometryEdit() {
  const stepBytes = useModelStore((s) => s.stepBytes);
  const geometryFormat = useModelStore((s) => s.geometryFormat);
  const properties = useModelStore((s) => s.properties);
  const applyGeometryEdit = useModelStore((s) => s.applyGeometryEdit);
  const undoGeometryEdit = useModelStore((s) => s.undoGeometryEdit);
  const splitError = useModelStore((s) => s.splitError);
  const setSplitError = useModelStore((s) => s.setSplitError);
  const [isSplitting, setIsSplitting] = useState(false);

  async function split(
    mode: SplitMode,
    axis: SplitAxis,
    position: number,
    faceIds: number[],
    // Bodies mode: the solids to cut, of which the plane cuts the ones it
    // crosses; empty cuts every body the plane crosses.
    bodyIds: number[] = [],
  ): Promise<boolean> {
    if (!stepBytes) {
      setSplitError(tr(geometryMessages).noFileToSplit);
      return false;
    }
    if (!Number.isFinite(position)) {
      setSplitError(tr(geometryMessages).planeNotANumber);
      return false;
    }
    if (mode === "faces" && faceIds.length === 0) {
      setSplitError(tr(geometryMessages).pickFaceToSplit);
      return false;
    }
    // The pieces of a split body stay regions of it (KOF-257): connected at
    // the cut, each with the settings of the body it came from.
    return run<EditReply & { bodySources: number[]; faceSources: number[] }>(
      "split_geometry",
      {
        split: {
          mode,
          ...splitPlane(axis, position),
          ...(mode === "faces" ? { faceIds } : {}),
          ...(mode === "bodies" && bodyIds.length > 0 ? { bodyIds } : {}),
        },
      },
      (reply) => reply.bodySources,
      "regions",
      (reply) => reply.faceSources,
    );
  }

  // Combine `target` with `tools`; the result replaces the target body.
  async function combine(
    op: BooleanOp,
    target: number,
    tools: number[],
    keepTools: boolean,
  ): Promise<boolean> {
    if (!stepBytes) {
      setSplitError(tr(geometryMessages).noFileToCombine);
      return false;
    }
    if (tools.length === 0) {
      setSplitError(tr(geometryMessages).pickToolBody);
      return false;
    }
    const bodyIds = properties
      .filter(isCadBody)
      .map((p) => p.id)
      .sort((a, b) => a - b);
    return run(
      "boolean_geometry",
      { boolean: { op, target, tools, keepTools } },
      (reply) =>
        booleanBodySources(
          bodyIds,
          op,
          target,
          tools,
          keepTools,
          reply.bodyCount,
        ),
      // A Boolean's pieces are bodies of their own.
      "bodies",
    );
  }

  // Remove the hinges a failed mesh reported. Separating can leave a body in
  // pieces, which the user then has to decide about.
  async function repairHinges(repair: RepairHingesOptions): Promise<boolean> {
    if (!stepBytes) {
      setSplitError(tr(geometryMessages).noFileToRepair);
      return false;
    }
    if (!Number.isFinite(repair.width) || repair.width <= 0) {
      setSplitError(tr(geometryMessages).repairWidthNotPositive);
      return false;
    }
    const bodiesBefore = properties.filter(isCadBody).length;
    const ok = await run<EditReply & { bodySources: number[] }>(
      "repair_hinges",
      { repair },
      (reply) => reply.bodySources,
      // Separating at a hinge makes the pieces bodies of their own.
      "bodies",
    );
    if (ok) {
      const state = useModelStore.getState();
      const bodies = state.properties.filter(isCadBody).length;
      if (bodies > bodiesBefore)
        state.setRemeshNotice(tr(geometryMessages).nowSeparateBodies(bodies));
    }
    return ok;
  }

  // Divide the cone tips a failed mesh reported.
  function splitConeTips(faceIds: number[]): Promise<boolean> {
    if (!stepBytes) {
      setSplitError(tr(geometryMessages).noFileToSplitConeTips);
      return Promise.resolve(false);
    }
    return run("split_cone_tips", { faceIds });
  }

  // maxWidth in mm
  function repairFaces(faceIds: number[], maxWidth: number): Promise<boolean> {
    if (!stepBytes) {
      setSplitError(tr(geometryMessages).noFileToRepairFaces);
      return Promise.resolve(false);
    }
    return run("repair_faces", { faceIds, maxWidth });
  }

  // Close the gaps between imported faces that bound no closed solid, up to the
  // minimum element size (mm, as field text).
  function closeGaps(minElementSize: string): Promise<boolean> {
    if (!stepBytes) {
      setSplitError(tr(geometryMessages).noFileToCloseGaps);
      return Promise.resolve(false);
    }
    return run<EditReply & { bodySources: number[] }>(
      "close_gaps",
      { maxGap: parseStored(minElementSize) },
      (reply) => reply.bodySources,
      "bodies",
    );
  }

  // `bodySources` maps the edited model's bodies back to the old ones when the
  // edit knows it (a Boolean, a hinge repair), so their settings survive the
  // renumbering.
  async function run<Reply extends EditReply = EditReply>(
    type: GeometryEdit,
    edit: Record<string, unknown>,
    bodySources?: (reply: Reply) => number[],
    piecesAs?: "regions" | "bodies",
    // Which old face each face of the edited geometry is, when the edit left
    // it unchanged: the groups on it are kept.
    faceSources?: (reply: Reply) => number[],
  ): Promise<boolean> {
    const { beginRun, endRun, runIsActive } = useModelStore.getState();
    const runId = beginRun("geometry");
    if (runId === null) {
      setSplitError(runningText());
      return false;
    }
    setSplitError(null);
    setIsSplitting(true);
    const openSurface = useModelStore.getState().stepSurface?.openSurface;
    const defect =
      type === "close_gaps" && openSurface
        ? openDefect(openSurface)
        : REPAIRED_DEFECT[type];
    try {
      const reply = await sendToWorker<Reply>(
        type,
        { bytes: stepBytes, format: geometryFormat, ...edit },
        "geometry",
      );
      if (!runIsActive(runId)) return false;
      applyGeometryEdit(
        reply.bytes,
        reply.cadFaces,
        {
          points: reply.points,
          triangles: reply.triangles,
          bodyIds: reply.bodyIds,
          faceIds: reply.faceIds,
          openSurface: reply.openSurface,
        },
        reply.bodyCount,
        bodySources?.(reply),
        piecesAs,
        faceSources?.(reply),
      );
      if (defect)
        track("geometry_repair_completed", { ...workflowParams(), defect });
      return true;
    } catch (err) {
      // New analysis replaced the model and the worker with it.
      if (!runIsActive(runId)) return false;
      // The worker may already hold the edited shape the store did not take;
      // replace it so the next mesh reloads the file the store has.
      resetWorker();
      // The engine's message names the face or body and the fix; the C++ type
      // the worker prefixes it with says nothing to the user.
      const message = err instanceof Error ? err.message : String(err);
      setSplitError(message.replace(/^std::\w+: /, ""));
      if (defect)
        track("geometry_repair_failed", { ...workflowParams(), defect });
      return false;
    } finally {
      setIsSplitting(false);
      endRun(runId);
    }
  }

  // Step back to the geometry before the last edit. The worker still holds the
  // edited shape and would mesh it — volume_mesh only reloads into a fresh
  // module — so replace the worker; the next mesh reloads the restored file.
  function undo() {
    setSplitError(null);
    undoGeometryEdit();
    resetWorker();
  }

  return {
    split,
    combine,
    repairHinges,
    splitConeTips,
    repairFaces,
    closeGaps,
    undo,
    isSplitting,
    splitError,
    setSplitError,
  };
}
