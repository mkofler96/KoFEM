// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// JS-0455 checks DOM attributes; these are Three.js objects whose properties
// are checked by React Three Fiber's TypeScript types. Annotate only those props.

// Fixed-support markers: a small triangular cone at every constrained node.

import { useMemo } from "react";
import { Quaternion, Vector3 } from "three";
import { useModelStore } from "../../store/modelStore";
import type { Constraint } from "../../store/boundaryRebuild";
import type { NamedBcGroup } from "../../store/boundaryGroups";
import type { MeshTopology } from "./useMeshTopology";
import { modelCentroid, nodePosition } from "./bcOverlayShared";

// The constraints of the supports on screen. A constraint names its support
// by index (Constraint.group); a node of a shown support keeps its cone even
// when a hidden one holds it too.
function shownConstraints(
  constraints: readonly Constraint[],
  bcGroups: readonly NamedBcGroup[],
  hiddenIds: readonly number[],
): readonly Constraint[] {
  if (hiddenIds.length === 0) return constraints;
  return constraints.filter((c) => {
    if (c.group === undefined)
      throw new Error(
        `support marker: the constraint on node ${c.nodeId} names no support`,
      );
    return !hiddenIds.includes(bcGroups[c.group].id);
  });
}

interface BcNodeMarkersProps {
  topology: MeshTopology;
  showResult: boolean;
}

export function BcNodeMarkers({ topology, showResult }: BcNodeMarkersProps) {
  const nodes = useModelStore((s) => s.nodes);
  const allConstraints = useModelStore((s) => s.constraints);
  const bcGroups = useModelStore((s) => s.bcGroups);
  const hiddenIds = useModelStore((s) => s.hiddenBoundary.bc);
  const constraints = useMemo(
    () => shownConstraints(allConstraints, bcGroups, hiddenIds),
    [allConstraints, bcGroups, hiddenIds],
  );
  const { nodeMap, modelSize, boundaryQuadFaceIds, boundaryTriFaceIds } =
    topology;

  // BC markers — one small triangular cone per constrained node (apex at the
  // node, base outward), replacing the former single centroid marker. Each
  // marker is oriented along the outward normal of the constrained surface,
  // accumulated area-weighted over the boundary faces whose nodes are all
  // constrained (the same membership test the surface loads use) — so markers
  // on a flat fixed face all point along its normal instead of fanning out at
  // edges and corners, while nodes on a curved face get averaged directions.
  const bcNodeMarkers = useMemo(() => {
    if (constraints.length === 0 || nodes.length === 0) return [];
    const ids = new Set(constraints.map((c) => c.nodeId));

    // Model centroid — orients face normals outward, and is the fallback
    // direction for a constrained node on no boundary face.
    const centroid = modelCentroid(nodes);
    const posOf = (id: number) => nodePosition(nodeMap, id);

    const outward = new Map<number, Vector3>();
    const addFace = (faceIds: number[]) => {
      if (!faceIds.every((id) => ids.has(id))) return;
      const pts = faceIds.map(posOf);
      if (pts.some((pt) => pt === null)) return;
      const corners = pts as Vector3[];

      // Area-weighted normal: triangle directly, quad via its diagonals.
      const normal = new Vector3();
      if (corners.length === 3) {
        normal
          .copy(corners[1])
          .sub(corners[0])
          .cross(new Vector3().copy(corners[2]).sub(corners[0]));
      } else {
        normal
          .copy(corners[2])
          .sub(corners[0])
          .cross(new Vector3().copy(corners[3]).sub(corners[1]));
      }
      if (normal.lengthSq() < 1e-30) return;

      const fc = new Vector3();
      for (const v of corners) fc.add(v);
      fc.divideScalar(corners.length);
      if (normal.dot(new Vector3().copy(centroid).sub(fc)) > 0) normal.negate();

      for (const id of faceIds)
        outward.set(id, (outward.get(id) ?? new Vector3()).add(normal));
    };
    for (const tri of boundaryTriFaceIds) addFace(tri);
    for (const quad of boundaryQuadFaceIds) addFace(quad);

    const down = new Vector3(0, -1, 0);
    const markers: {
      nodeId: number;
      pos: [number, number, number];
      quaternion: Quaternion;
    }[] = [];
    for (const id of ids) {
      const pos = posOf(id);
      if (!pos) continue;
      let dir = outward.get(id);
      if (!dir || dir.lengthSq() < 1e-30)
        dir = new Vector3().copy(pos).sub(centroid);
      if (dir.lengthSq() < 1e-30) continue;
      dir.normalize();
      // Rotate so that -Y (cone base direction) aligns with the outward normal
      const quaternion = new Quaternion().setFromUnitVectors(down, dir);
      markers.push({ nodeId: id, pos: [pos.x, pos.y, pos.z], quaternion });
    }
    return markers;
  }, [constraints, nodeMap, nodes, boundaryTriFaceIds, boundaryQuadFaceIds]);

  if (showResult) return null;
  return (
    <>
      {/* BC markers — a small triangular fixed-support symbol at every
          constrained node (3-sided cone, apex at the node, base outward) */}
      {bcNodeMarkers.map((m) => (
        <group
          key={`bc-node-${m.nodeId}`}
          name="bc-marker"
          // skipcq: JS-0455 -- typed React Three Fiber property
          position={m.pos}
          // skipcq: JS-0455 -- typed React Three Fiber property
          quaternion={m.quaternion}
        >
          <mesh
            // skipcq: JS-0455 -- typed React Three Fiber property
            position={[0, -modelSize * 0.025, 0]}
          >
            <coneGeometry
              // skipcq: JS-0455 -- typed React Three Fiber property
              args={[modelSize * 0.02, modelSize * 0.05, 3]}
            />
            <meshStandardMaterial color="#dc2626" />
          </mesh>
        </group>
      ))}
    </>
  );
}
