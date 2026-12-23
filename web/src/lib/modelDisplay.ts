// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { intlTag, tr } from "../i18n/useLocale";
import { formatExponential, formatPrecision } from "../i18n/numbers";
import { modelSummaryMessages } from "../i18n/messages/viewport";
import { solveMessages } from "../i18n/messages/solve";
import { meshMessages } from "../i18n/messages/mesh";
import { shellMessages } from "../i18n/messages/shell";
import type { NodeCountReading } from "../hooks/useMeshStatistics";
import type { PickGeometry } from "./facePick";
import type { Property } from "../store/geometrySlice";
import { isNodalFace } from "../store/boundaryRebuild";

// eslint-disable-next-line kofem/no-silent-fallback -- display precision of a formatter, not model data
export function fmt(v: number, digits = 3) {
  const intl = intlTag();
  if (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-2 && v !== 0))
    return formatExponential(v, digits, intl);
  return formatPrecision(v, digits + 1, intl);
}

// What is loaded, as the pre-flight checks and the status bar show it: the
// load groups by what they act on (KOF-628). A group of point picks, or on a
// coupling's reference point, is a point load; a group of edge picks an edge
// load; any other a face load. A group with nothing to apply to (it waits for
// a suppressed body) is not counted.
export interface LoadCounts {
  face: number;
  edge: number;
  point: number;
}

export function loadCounts(
  loadGroups: readonly {
    faces: readonly { nodeIds: number[]; geometry?: PickGeometry }[];
  }[],
  couplingGroups: readonly { refNodeId: number }[],
): LoadCounts {
  const refPoints = new Set(couplingGroups.map((c) => c.refNodeId));
  const counts: LoadCounts = { face: 0, edge: 0, point: 0 };
  for (const { faces } of loadGroups) {
    if (faces.length === 0) continue;
    if (faces.every((face) => isNodalFace(face, refPoints))) counts.point++;
    else if (faces.every((face) => face.geometry === "edge")) counts.edge++;
    else counts.face++;
  }
  return counts;
}

export function loadCountLabels(counts: LoadCounts): string[] {
  const text = tr(modelSummaryMessages);
  const parts: string[] = [];
  if (counts.face > 0) parts.push(text.faceLoads(counts.face));
  if (counts.edge > 0) parts.push(text.edgeLoads(counts.edge));
  if (counts.point > 0) parts.push(text.pointLoads(counts.point));
  return parts;
}

export function loadsSummary(counts: LoadCounts): string {
  return tr(modelSummaryMessages).loadsApplied(
    loadCountLabels(counts).join(" · "),
  );
}

// The mesh row of the Solve and Optimize pre-flight checks. A mesh made before
// a body was suppressed or restored is stale, and `stale` says why. The node
// count is the solve's, as the Mesh panel and the report give it (KOF-665):
// null while it is being counted.
export function meshCheckLabel(
  hasMesh: boolean,
  nodes: NodeCountReading | null,
  elementCount: number,
  stale: string | null,
): string {
  if (stale !== null) return stale;
  const text = tr(modelSummaryMessages);
  if (!hasMesh) return text.noMesh;
  const mesh = tr(meshMessages);
  if (nodes === null) return mesh.nodeCountPending;
  if (nodes.kind === "unreadable")
    return mesh.nodeCountUnreadable(nodes.reason);
  return text.meshReady(nodes.nodes, elementCount);
}

// The end of the mesh's row in the model tree: the solve's nodes, or that they
// could not be counted; the Mesh panel the row opens gives the reason.
// Nothing while they are being counted.
export function meshRowDetail(
  nodes: NodeCountReading | null,
  outOfDate: boolean,
  intl: string,
): string | undefined {
  const text = tr(shellMessages);
  if (outOfDate) return text.outOfDate;
  if (nodes === null) return undefined;
  if (nodes.kind === "unreadable") return text.nodesNotCounted;
  return text.nodeCount(nodes.nodes.toLocaleString(intl));
}

// The material row of the Solve and Optimize pre-flight checks, once every
// body resolves to a material: the bodies of the analysis and the materials
// they use (KOF-628). A shell section a mesh derived is part of its body, and
// a suppressed body is out of the analysis.
export function materialCheckLabel(
  materials: readonly { id: number; name: string; young: number }[],
  properties: readonly Pick<
    Property,
    "id" | "materialId" | "suppressed" | "sourceBodyId"
  >[],
): string {
  const text = tr(solveMessages);
  const bodies = properties.filter(
    (p) => p.sourceBodyId === undefined && !p.suppressed,
  );
  const used = materials.filter((m) =>
    bodies.some((p) => p.materialId === m.id),
  );
  if (bodies.length > 1)
    return text.materialsAssigned(bodies.length, used.length);
  const [material] = used;
  if (material === undefined)
    throw new Error(
      "materialCheckLabel: no body of the analysis has a material",
    );
  return text.materialAssigned(material.name, fmt(material.young, 3));
}
