// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Committed BC and load face highlights: a persistent coloured overlay on every
// face of every BC group (red) and load group (amber). The group a pick session
// targets is drawn stronger. A picked edge spans no triangle to fill; it is
// drawn as a line, and only for the group open in the model tree — the one the
// user is working on — so the edges of every other group stay out of the way.

import { useMemo } from "react";
import { useModelStore } from "../../store/modelStore";
import { shownGroups } from "../../store/viewSlice";
import type { BcFaceEntry } from "../../store/modelStore";
import type { BoundaryMeshTopo, Vec3 } from "../../lib/facePick";
import { buildEdgePositions, buildFacePositions } from "./useMeshTopology";
import type { MeshTopology, NodeMap } from "./useMeshTopology";
import { FaceOverlay } from "./FaceOverlay";
import { EdgeOverlay } from "./EdgeOverlay";

interface FaceHighlight {
  groupId: number;
  faceId: number;
  positions: Float32Array;
}

// One highlight per face across all groups; faces with no boundary triangles
// are skipped.
function groupFaceHighlights(
  groups: readonly { id: number; faces: readonly BcFaceEntry[] }[],
  boundaryMeshTopo: BoundaryMeshTopo | null,
  nodeMap: NodeMap,
): FaceHighlight[] | null {
  if (!boundaryMeshTopo) return null;
  return groups
    .flatMap((g) =>
      g.faces.map((f) => ({
        groupId: g.id,
        faceId: f.id,
        positions: buildFacePositions(
          f.nodeIds,
          boundaryMeshTopo.triangles,
          nodeMap,
        ),
      })),
    )
    .filter((h) => h.positions !== null) as FaceHighlight[];
}

interface EdgeHighlight {
  groupId: number;
  faceId: number;
  points: Vec3[];
}

// One line per picked edge of the open group (null: none open); entries
// picked as faces or points are drawn by the face overlay and the node markers
// instead.
function groupEdgeHighlights(
  groups: readonly { id: number; faces: readonly BcFaceEntry[] }[],
  openGroupId: number | null,
  boundaryMeshTopo: BoundaryMeshTopo | null,
  nodeMap: NodeMap,
): EdgeHighlight[] {
  if (!boundaryMeshTopo || openGroupId === null) return [];
  const highlights: EdgeHighlight[] = [];
  for (const g of groups) {
    if (g.id !== openGroupId) continue;
    for (const f of g.faces) {
      if (f.geometry !== "edge") continue;
      const points = buildEdgePositions(f.nodeIds, boundaryMeshTopo, nodeMap);
      if (points) highlights.push({ groupId: g.id, faceId: f.id, points });
    }
  }
  return highlights;
}

interface BcFaceHighlightsProps {
  topology: MeshTopology;
  showResult: boolean;
}

export function BcFaceHighlights({
  topology,
  showResult,
}: BcFaceHighlightsProps) {
  const pickTargetGroupId = useModelStore((s) => s.pickTargetGroupId);
  const allBcGroups = useModelStore((s) => s.bcGroups);
  const allLoadGroups = useModelStore((s) => s.loadGroups);
  const hidden = useModelStore((s) => s.hiddenBoundary);
  const bcGroups = useMemo(
    () => shownGroups(allBcGroups, hidden.bc),
    [allBcGroups, hidden.bc],
  );
  const loadGroups = useMemo(
    () => shownGroups(allLoadGroups, hidden.load),
    [allLoadGroups, hidden.load],
  );
  const treeTarget = useModelStore((s) => s.treeSelection.target);
  const openBcId =
    treeTarget.type === "item" && treeTarget.kind === "bc"
      ? treeTarget.id
      : null;
  const openLoadId =
    treeTarget.type === "item" && treeTarget.kind === "load"
      ? treeTarget.id
      : null;
  const { boundaryMeshTopo, nodeMap } = topology;

  // BC face highlights — all committed faces across all BC groups.
  // When in pick mode targeting a specific group, that group is highlighted stronger.
  const bcFaceHighlights = useMemo(
    () => groupFaceHighlights(bcGroups, boundaryMeshTopo, nodeMap),
    [bcGroups, boundaryMeshTopo, nodeMap],
  );

  // Load face highlights — all committed faces across all load groups.
  const loadFaceHighlights = useMemo(
    () => groupFaceHighlights(loadGroups, boundaryMeshTopo, nodeMap),
    [loadGroups, boundaryMeshTopo, nodeMap],
  );

  const bcEdgeHighlights = useMemo(
    () => groupEdgeHighlights(bcGroups, openBcId, boundaryMeshTopo, nodeMap),
    [bcGroups, openBcId, boundaryMeshTopo, nodeMap],
  );
  const loadEdgeHighlights = useMemo(
    () =>
      groupEdgeHighlights(loadGroups, openLoadId, boundaryMeshTopo, nodeMap),
    [loadGroups, openLoadId, boundaryMeshTopo, nodeMap],
  );

  if (showResult) return null;
  return (
    <>
      {/* BC face highlights — persistent coloured overlay for all committed BC faces */}
      {bcFaceHighlights?.map((h) => (
        <FaceOverlay
          key={`bc-face-${h.groupId}-${h.faceId}`}
          name="bc-face"
          positions={h.positions}
          color="#dc2626"
          opacity={pickTargetGroupId === h.groupId ? 0.45 : 0.25}
          renderOrder={1}
        />
      ))}

      {/* Load face highlights — persistent coloured overlay for all committed load faces */}
      {loadFaceHighlights?.map((h) => (
        <FaceOverlay
          key={`load-face-${h.groupId}-${h.faceId}`}
          name="load-face"
          positions={h.positions}
          color="#d97706"
          opacity={pickTargetGroupId === h.groupId ? 0.45 : 0.25}
          renderOrder={1}
        />
      ))}

      {bcEdgeHighlights.map((h) => (
        <EdgeOverlay
          key={`bc-edge-${h.groupId}-${h.faceId}`}
          name="bc-edge-highlight"
          points={h.points}
          color="#dc2626"
          opacity={0.6}
          renderOrder={1}
        />
      ))}

      {loadEdgeHighlights.map((h) => (
        <EdgeOverlay
          key={`load-edge-${h.groupId}-${h.faceId}`}
          name="load-edge-highlight"
          points={h.points}
          color="#d97706"
          opacity={0.6}
          renderOrder={1}
        />
      ))}
    </>
  );
}
