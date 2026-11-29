// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the support and load cards of a 2D model check against (KOF-523): the
// 2D mesh's section while it is the mesh of the 2D bodies as they are now,
// else the plane of their basis alone, whose edges are not known until the
// body is meshed. The cards' warnings are the solve's own refusals
// (lib/planeLoads), and their summary measures the section edges a group
// acts on instead of a CAD face area (lib/groupSummary).

import type { Node, PlaneMesh, Property } from "../store/geometrySlice";
import type { BcFaceEntry } from "../store/boundaryGroups";
import {
  planeGroupEdges,
  type PlaneCheck,
  type PlaneSection,
} from "./planeLoads";
import {
  planeBodies,
  planeMeshTarget,
  planeModelRefusal,
  sameBasis,
} from "./planeModel";

export interface PlaneCardContext {
  section: PlaneCheck;
  /** The thickness (plane stress) or depth (plane strain) the solve spreads
   *  a load over, mm; null while the bodies have none it can take. */
  thickness: number | null;
}

/** The plane a 2D model's cards check against, or null when the model has
 *  no 2D body with a basis, or its bodies make no model (the Mesh step says
 *  why). */
export function planeCardContext(
  properties: Property[],
  planeMesh: PlaneMesh | null,
): PlaneCardContext | null {
  const bodies = planeBodies(properties);
  if (bodies.length === 0 || planeModelRefusal(properties) !== null)
    return null;
  const based = bodies.find((body) => body.planeBasis !== undefined);
  if (based?.planeBasis === undefined) return null;
  const current =
    planeMesh !== null &&
    planeMesh.bodyIds.length === bodies.length &&
    bodies.every((body, k) => {
      const meshed = planeMesh.bases[k];
      return (
        planeMesh.bodyIds[k] === body.id &&
        body.planeBasis !== undefined &&
        meshed !== undefined &&
        sameBasis(body.planeBasis.basis, meshed)
      );
    });
  const target = planeMeshTarget(properties);
  return {
    section: current
      ? { frame: planeMesh.frame, edges: planeMesh.edges }
      : { frame: based.planeBasis.frame, edges: null },
    thickness: target.kind === "plane" ? target.thickness : null,
  };
}

/** The section edges a group acts on, as [ax, ay, az, bx, by, bz] per edge
 *  for the Rust module's sectionEdgeLength; "unmeshed" before the 2D mesh,
 *  "noEdge" when an entry has no edge in the section. */
export type PlaneGroupSegments =
  | { state: "segments"; segments: Float64Array }
  | { state: "unmeshed" }
  | { state: "noEdge" };

export function planeGroupSegments(
  faces: readonly BcFaceEntry[],
  section: PlaneCheck,
  nodes: readonly Node[],
): PlaneGroupSegments {
  if (section.edges === null) return { state: "unmeshed" };
  const meshed: PlaneSection = { frame: section.frame, edges: section.edges };
  const edges = planeGroupEdges(faces, meshed);
  if (edges === null) return { state: "noEdge" };
  const segments = new Float64Array(6 * edges.length);
  edges.forEach((edge, k) =>
    edge.forEach((id, end) => {
      // A 2D mesh is numbered from 0 (applyPlaneMesh): a node id is its index.
      const node = nodes[id];
      if (node?.id !== id)
        throw new Error(`planeGroupSegments: no node ${id} at index ${id}`);
      segments.set([node.x, node.y, node.z], 6 * k + 3 * end);
    }),
  );
  return { state: "segments", segments };
}
