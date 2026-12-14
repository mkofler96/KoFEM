// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Supports and loads of a 2D model (KOF-522). They stay picked on the faces
// of the 3D part: a group entry on a CAD face acts on the boundary edges of
// the 2D section that lie on that face, an entry picked on the section
// without a CAD face on the edges its nodes cover. Forces are projected onto
// the plane's (u, v). Whatever cannot act in the plane — a force along the
// normal, a moment, an entry with no edge in the section, a support along the
// normal only — is a refusal naming the group: nothing is left out.
//
// planeLoadProblem and planeSupportProblem are the in-plane check of one
// group, for the solve here and for the load and support cards (KOF-523).
// A card checks before the 2D mesh too, against the basis alone: then only
// the directions, as the section's edges are not known yet.

import type {
  BcFaceEntry,
  NamedBcGroup,
  NamedLoadGroup,
} from "../store/boundaryGroups";
import { loadComponents, loadKind } from "../store/boundaryGroups";
import type { PlaneFrame } from "./planeBasis";
import type { PlaneLoad, PlaneSupport } from "./solve/planeRust";
import { intlTag, tr } from "../i18n/useLocale";
import { formatSignificant } from "../i18n/numbers";
import { planeMessages } from "../i18n/messages/plane";

/** A boundary edge of the 2D section, between two nodes (store node ids),
 *  on the 1-based CAD face of the 3D body it lies on. */
export interface PlaneEdge {
  a: number;
  b: number;
  face: number;
}

export interface PlaneSection {
  frame: PlaneFrame;
  edges: readonly PlaneEdge[];
}

/** What a group is checked against: the meshed section, or the basis's
 *  plane before meshing (`edges` null). */
export interface PlaneCheck {
  frame: PlaneFrame;
  edges: readonly PlaneEdge[] | null;
}

type Edge = [number, number];
type Vec3 = readonly [number, number, number];

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const AXES = ["x", "y", "z"] as const;

// A component below this share of the vector's size is round-off.
const RELATIVE_ZERO = 1e-9;

// "1.5", "-0.25": up to six significant digits.
const shortNumber = (value: number) => formatSignificant(value, 6, intlTag());

// Why an entry of a group has no edge to act on.
type EdgeFailure =
  | { reason: "point"; entry: BcFaceEntry }
  | { reason: "noEdgeOnFace"; entry: BcFaceEntry; face: number }
  | { reason: "noEdge"; entry: BcFaceEntry };

// The edges a group's entries act on, each once, or the first entry that has
// none. Without the section's edges, only points fail.
function findGroupEdges(
  entries: readonly BcFaceEntry[],
  section: PlaneCheck,
): { edges: Edge[] } | { failure: EdgeFailure } {
  const edges: Edge[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.geometry === "point")
      return { failure: { reason: "point", entry } };
    if (section.edges === null) continue;
    const nodes = new Set(entry.nodeIds);
    const covered = section.edges.filter((edge) =>
      entry.cadFaceId !== undefined
        ? edge.face === entry.cadFaceId
        : nodes.has(edge.a) && nodes.has(edge.b),
    );
    if (covered.length === 0)
      return {
        failure:
          entry.cadFaceId !== undefined
            ? { reason: "noEdgeOnFace", entry, face: entry.cadFaceId }
            : { reason: "noEdge", entry },
      };
    for (const { a, b } of covered) {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([a, b]);
    }
  }
  return { edges };
}

function edgeProblem(owner: string, failure: EdgeFailure): string {
  const text = tr(planeMessages);
  const { label } = failure.entry;
  switch (failure.reason) {
    case "point":
      return text.pointEntry(owner, label);
    case "noEdgeOnFace":
      return text.noEdgeOnFace(owner, label, failure.face);
    case "noEdge":
      return text.noEdge(owner, label);
  }
}

// The edges a group acts on, or the refusal naming the entry that has none.
function groupEdges(
  owner: string,
  entries: readonly BcFaceEntry[],
  section: PlaneCheck,
): { edges: Edge[] } | { problem: string } {
  const found = findGroupEdges(entries, section);
  return "failure" in found
    ? { problem: edgeProblem(owner, found.failure) }
    : found;
}

type LoadAction =
  | { kind: "force"; force: [number, number] }
  | { kind: "pressure"; pressure: number };

function loadAction(
  group: NamedLoadGroup,
  section: PlaneCheck,
): { action: LoadAction; edges: Edge[] } | { problem: string } {
  const text = tr(planeMessages);
  const name = text.namedLoad(group.name);
  const kind = loadKind(group);
  if (kind === "moment") {
    const moment = loadComponents(group);
    const size = Math.hypot(...moment);
    const aboutNormal = Math.abs(dot(moment, section.frame.normal));
    return {
      problem:
        size - aboutNormal > RELATIVE_ZERO * size
          ? text.inPlaneMoment(name)
          : text.momentAboutNormal(name),
    };
  }
  let action: LoadAction;
  if (kind === "pressure")
    action = { kind: "pressure", pressure: group.totalForce };
  else {
    const force = loadComponents(group);
    const along = dot(force, section.frame.normal);
    if (Math.abs(along) > RELATIVE_ZERO * Math.hypot(...force)) {
      // Named by the component the user typed when the unit normal is an
      // axis: its other two components are round-off.
      const { normal } = section.frame;
      const axis = [0, 1, 2].find((k) =>
        [0, 1, 2].every((j) => j === k || Math.abs(normal[j]) <= RELATIVE_ZERO),
      );
      return {
        problem:
          axis !== undefined
            ? text.normalForceAxis(name, AXES[axis], shortNumber(force[axis]))
            : text.normalForce(name, shortNumber(along)),
      };
    }
    action = {
      kind: "force",
      force: [dot(force, section.frame.u), dot(force, section.frame.v)],
    };
  }
  const edges = groupEdges(name, group.faces, section);
  if ("problem" in edges) return edges;
  return { action, edges: edges.edges };
}

function supportAction(
  group: NamedBcGroup,
  section: PlaneCheck,
): { held: Omit<PlaneSupport, "group">; edges: Edge[] } | { problem: string } {
  const text = tr(planeMessages);
  const name = text.namedSupport(group.name);
  if (group.dofs.some((dof) => dof > 2))
    return { problem: text.supportRotation(name) };
  const { u, v } = section.frame;
  // Each held axis d asks w·e_d = value_d of the in-plane displacement
  // w = ux·u + uy·v: the row (u_d, v_d). A row with neither is the normal.
  const rows = group.dofs.map((dof, i) => ({
    dof,
    cu: u[dof],
    cv: v[dof],
    value: group.values[i],
  }));
  const inPlane = rows.filter((r) => Math.hypot(r.cu, r.cv) > RELATIVE_ZERO);
  if (inPlane.length === 0) return { problem: text.supportNormalOnly(name) };
  // The normal direction is not a DOF of the 2D model: holding it in place is
  // what the idealisation already does, moving it is not.
  const moved = rows.find(
    (r) => Math.hypot(r.cu, r.cv) <= RELATIVE_ZERO && r.value !== 0,
  );
  if (moved !== undefined)
    return { problem: text.supportNormalMove(name, shortNumber(moved.value)) };
  // Whether a row asks something else of (ux, uy) than its value.
  const off = (r: (typeof rows)[number], ux: number, uy: number) =>
    Math.abs(r.cu * ux + r.cv * uy - r.value) >
    RELATIVE_ZERO * Math.max(1, Math.abs(r.value));
  const held: Omit<PlaneSupport, "group"> = {};
  // Two independent rows hold both in-plane directions: solve for (ux, uy).
  for (let i = 0; i < inPlane.length; i++)
    for (let j = i + 1; j < inPlane.length; j++) {
      const first = inPlane[i];
      const second = inPlane[j];
      const det = first.cu * second.cv - first.cv * second.cu;
      if (Math.abs(det) > RELATIVE_ZERO) {
        const ux = (first.value * second.cv - second.value * first.cv) / det;
        const uy = (first.cu * second.value - second.cu * first.value) / det;
        held.ux = ux;
        held.uy = uy;
        // A third row asks the same of (ux, uy), or holds against them.
        const against = inPlane.filter((r) => off(r, ux, uy));
        if (against.length > 0)
          return {
            problem: text.supportSkew(
              name,
              against.map((r) => AXES[r.dof]).join(", "),
            ),
          };
        const edges = groupEdges(name, group.faces, section);
        if ("problem" in edges) return edges;
        return { held: clean(held), edges: edges.edges };
      }
    }
  // One direction: every row must hold u itself or v itself, all the same
  // one, at the same displacement.
  const row = inPlane[0];
  const alongU = Math.abs(row.cv) <= RELATIVE_ZERO;
  const alongV = Math.abs(row.cu) <= RELATIVE_ZERO;
  const value = alongU ? row.value / row.cu : row.value / row.cv;
  const disagree = inPlane.filter((r) => {
    const other = alongU ? r.cv : r.cu;
    return (
      (!alongU && !alongV) ||
      Math.abs(other) > RELATIVE_ZERO ||
      off(r, alongU ? value : 0, alongU ? 0 : value)
    );
  });
  if (disagree.length > 0)
    return {
      problem: text.supportSkew(
        name,
        inPlane.map((r) => AXES[r.dof]).join(", "),
      ),
    };
  if (alongU) held.ux = value;
  else held.uy = value;
  const edges = groupEdges(name, group.faces, section);
  if ("problem" in edges) return edges;
  return { held: clean(held), edges: edges.edges };
}

// −0 and round-off below RELATIVE_ZERO read as the 0 the user typed.
function clean(held: Omit<PlaneSupport, "group">): Omit<PlaneSupport, "group"> {
  const tidy = (x: number) => (Math.abs(x) < RELATIVE_ZERO ? 0 : x);
  return {
    ...(held.ux !== undefined ? { ux: tidy(held.ux) } : {}),
    ...(held.uy !== undefined ? { uy: tidy(held.uy) } : {}),
  };
}

/** Why the load group cannot act in the 2D section, or null when it can. */
export function planeLoadProblem(
  group: NamedLoadGroup,
  section: PlaneCheck,
): string | null {
  const action = loadAction(group, section);
  return "problem" in action ? action.problem : null;
}

/** The global axes (0 x, 1 y, 2 z) with a component in the plane: the
 *  directions a support can hold there (supportAction), all a support form
 *  offers on a 2D model. */
export function inPlaneAxes(frame: Pick<PlaneFrame, "u" | "v">): number[] {
  return [0, 1, 2].filter(
    (axis) => Math.hypot(frame.u[axis], frame.v[axis]) > RELATIVE_ZERO,
  );
}

/** Why the support group cannot act in the 2D section, or null when it can. */
export function planeSupportProblem(
  group: NamedBcGroup,
  section: PlaneCheck,
): string | null {
  const action = supportAction(group, section);
  return "problem" in action ? action.problem : null;
}

/** The section edges, as node pairs, a group's entries act on, each once;
 *  null when an entry has none (planeLoadProblem / planeSupportProblem say
 *  why). */
export function planeGroupEdges(
  entries: readonly BcFaceEntry[],
  section: PlaneSection,
): Edge[] | null {
  const found = findGroupEdges(entries, section);
  return "failure" in found ? null : found.edges;
}

/** The edge groups, supports and loads of the 2D solve (lib/solve/planeRust),
 *  supports' groups first. Throws one message naming every group that
 *  cannot act in the plane. */
export function planeLoadCase(
  bcGroups: readonly NamedBcGroup[],
  loadGroups: readonly NamedLoadGroup[],
  section: PlaneSection,
): {
  edgeGroups: { edges: Edge[] }[];
  supports: PlaneSupport[];
  loads: PlaneLoad[];
} {
  const problems: string[] = [];
  const edgeGroups: { edges: Edge[] }[] = [];
  const supports: PlaneSupport[] = [];
  const loads: PlaneLoad[] = [];
  for (const group of bcGroups) {
    const action = supportAction(group, section);
    if ("problem" in action) {
      problems.push(action.problem);
      continue;
    }
    supports.push({ group: edgeGroups.length, ...action.held });
    edgeGroups.push({ edges: action.edges });
  }
  for (const group of loadGroups) {
    const action = loadAction(group, section);
    if ("problem" in action) {
      problems.push(action.problem);
      continue;
    }
    loads.push({ group: edgeGroups.length, ...action.action });
    edgeGroups.push({ edges: action.edges });
  }
  if (problems.length > 0) throw new Error(problems.join(" "));
  return { edgeGroups, supports, loads };
}
