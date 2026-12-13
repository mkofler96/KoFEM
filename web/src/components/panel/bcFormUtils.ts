// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import { parseDecimal } from "../../i18n/numbers";
import { loadKind, loadComponents } from "../../store/modelStore";
import type {
  FaceSelection,
  LoadKind,
  NamedBcGroup,
  NamedLoadGroup,
} from "../../store/modelStore";
import { sharedValue } from "../../store/boundaryGroups";
import { fmt } from "../../lib/modelDisplay";
import { pickName } from "../../lib/facePick";
import type { PickGeometry } from "../../lib/facePick";
import { intlTag, tr } from "../../i18n/useLocale";
import { boundaryMessages } from "../../i18n/messages/boundary";

export const DOF_LABELS = ["Ux", "Uy", "Uz", "Rx", "Ry", "Rz"];
export const FORCE_LABELS = ["Fx", "Fy", "Fz"];
export const MOMENT_LABELS = ["Mx", "My", "Mz"];

// What a load's fields hold before the user types: a force and a moment are
// different quantities, so each kind keeps its own vector, and switching the
// Type shows that kind's values, in the create form and the edit form alike
// (KOF-626).
export const LOAD_VECTOR_DEFAULTS: Readonly<
  Record<"force" | "moment", readonly [string, string, string]>
> = {
  force: ["0", "-10000", "0"],
  moment: ["0", "0", "1000"],
};
export const PRESSURE_DEFAULT = "10";

// "Ux, Uy, Uz = 0" for a support that holds its directions at one value,
// "Ux = 0.5, Uy = 0.1" for one that holds each at its own.
export function supportGroupMeta(group: NamedBcGroup): string {
  const shared = sharedValue(group);
  return shared !== null
    ? `${group.dofs.map((dof) => DOF_LABELS[dof]).join(", ")} = ${shared}`
    : group.dofs
        .map((dof, i) => `${DOF_LABELS[dof]} = ${group.values[i]}`)
        .join(", ");
}

// One-line summary of a load group for the group list: pressure magnitude, or
// the non-zero force/moment components (e.g. "Fx = 100, Fz = -50 N").
export function loadGroupMeta(group: NamedLoadGroup): string {
  const kind = loadKind(group);
  if (kind === "pressure") return `p = ${fmt(group.totalForce)} MPa`;
  const labels = kind === "moment" ? MOMENT_LABELS : FORCE_LABELS;
  const unit = kind === "moment" ? "N·mm" : "N";
  const parts = loadComponents(group)
    .map((value, i) => (value !== 0 ? `${labels[i]} = ${fmt(value)}` : null))
    .filter((part): part is string => part !== null);
  return `${parts.join(", ")} ${unit}`;
}

// Stable list key for a picked face: a face is uniquely determined by its node
// set, so a compact signature of it identifies the entry across re-renders.
export function faceKey(face: FaceSelection): string {
  return `${face.nodeIds.length}-${face.nodeIds[0]}-${face.nodeIds[face.nodeIds.length - 1]}`;
}

// Committed entries for a set of picked selections. The picked GEOMETRY rides
// along on each entry: only a "point" changes how the solver applies the group
// (a single node spans no element face, so a load on it is applied at the node
// rather than integrated as a traction — see rebuildLoads), and the panel must
// state which it was rather than let a downstream builder guess from the node
// count.
export function toFaceEntries(
  faces: FaceSelection[],
  existingCount: number,
  geometry: PickGeometry,
) {
  return faces.map((face, i) => ({
    label: pickName(geometry, existingCount + i + 1),
    nodeIds: face.nodeIds,
    geometry,
    // A whole CAD face survives a re-mesh (see BcFaceEntry.cadFaceId).
    ...(face.cadFaceId !== undefined ? { cadFaceId: face.cadFaceId } : {}),
    ...(face.solidId !== undefined ? { solidId: face.solidId } : {}),
  }));
}

// A zero pressure is a no-op load: it contributes nothing to the RHS and the
// solver returns a plausible-looking field with the input silently discarded.
// Reject it (and non-finite input) instead of coercing to 0.
export function parsePressure(
  raw: string,
  onError: (msg: string) => void,
): number | null {
  const pressure = parseDecimal(raw, intlTag());
  if (!isFinite(pressure) || pressure === 0) {
    onError(tr(boundaryMessages).pressureInvalid);
    return null;
  }
  return pressure;
}

// Parse a componentwise force/moment vector. Reject non-finite components and
// the all-zero vector (a no-op load that would be silently discarded).
export function parseLoadVector(
  vec: [string, string, string],
  kind: LoadKind,
  onError: (msg: string) => void,
): [number, number, number] | null {
  const text = tr(boundaryMessages);
  const moment = kind === "moment";
  const intl = intlTag();
  const parsed = vec.map((comp) => parseDecimal(comp, intl));
  if (parsed.some((comp) => !isFinite(comp))) {
    onError(moment ? text.momentComponentInvalid : text.forceComponentInvalid);
    return null;
  }
  if (parsed.every((comp) => comp === 0)) {
    onError(moment ? text.momentZero : text.forceZero);
    return null;
  }
  return [parsed[0], parsed[1], parsed[2]];
}

// A region tie welds only what lies within its search distance, so a zero or
// unreadable distance welds nothing at all and leaves the assembly split.
// Reject it here rather than let the solve fail on a singular matrix.
export function parseTieDistance(
  raw: string,
  onError: (msg: string) => void,
): number | null {
  const distance = parseDecimal(raw, intlTag());
  if (!isFinite(distance) || distance <= 0) {
    onError(tr(boundaryMessages).searchDistanceInvalid);
    return null;
  }
  return distance;
}
