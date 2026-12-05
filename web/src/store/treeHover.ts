// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import type { PickGeometry } from "../lib/facePick";

// A model tree row whose object the view lights up while the pointer rests on
// it (KOF-574). Bodies, regions and interfaces have their own highlights
// (highlightBodyId, highlightInterfaceId); a body refinement uses its body's.
export type HighlightTreeItem = {
  kind: "bc" | "load" | "tie" | "contact" | "coupling" | "faceRefinement";
  id: number;
};

interface Entry {
  nodeIds: number[];
  geometry?: PickGeometry;
}

interface ShownBoundary {
  bc: readonly { id: number; faces: readonly Entry[] }[];
  load: readonly { id: number; faces: readonly Entry[] }[];
  tie: readonly {
    id: number;
    facesA: readonly Entry[];
    facesB: readonly Entry[];
  }[];
  contact: readonly {
    id: number;
    facesA: readonly Entry[];
    facesB: readonly Entry[];
  }[];
  coupling: readonly {
    id: number;
    faces: readonly Entry[];
    refNodeId: number;
  }[];
}

export interface HoveredBoundary {
  entries: readonly Entry[];
  refNodeId: number | null;
}

// What the hovered row lights up on the mesh, from the groups the view shows:
// null when nothing is hovered, the row is a face refinement (drawn on the
// geometry) or its group is hidden.
export function hoveredBoundary(
  shown: ShownBoundary,
  item: HighlightTreeItem | null,
): HoveredBoundary | null {
  if (item === null) return null;
  const { kind, id } = item;
  if (kind === "faceRefinement") return null;
  if (kind === "tie" || kind === "contact") {
    const group = shown[kind].find((g) => g.id === id);
    return group
      ? { entries: [...group.facesA, ...group.facesB], refNodeId: null }
      : null;
  }
  if (kind === "coupling") {
    const group = shown.coupling.find((g) => g.id === id);
    return group ? { entries: group.faces, refNodeId: group.refNodeId } : null;
  }
  const group = shown[kind].find((g) => g.id === id);
  return group ? { entries: group.faces, refNodeId: null } : null;
}
