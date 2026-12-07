// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// JS-0455 checks DOM attributes; these are Three.js objects whose properties
// are checked by React Three Fiber's TypeScript types. Annotate only those props.

// The support, load, tie, contact or coupling whose model tree row the pointer
// rests on (KOF-574), drawn over every other overlay in the tree's accent
// colour: its faces, its edges, its points, and for a coupling the spider to
// its reference point.

import { useMemo } from "react";
import { useModelStore } from "../../store/modelStore";
import { useShownGroups } from "../../hooks/useShownGroups";
import { hoveredBoundary } from "../../store/treeHover";
import { buildEdgePositions, buildFacePositions } from "./useMeshTopology";
import type { MeshTopology } from "./useMeshTopology";
import { FaceOverlay } from "./FaceOverlay";
import { EdgeOverlay } from "./EdgeOverlay";
import { ScreenSized } from "./ScreenSized";

// The model tree's accent (--accent), so the lit object reads as the row.
const HOVER_COLOR = "#1f5fd0";
// Radius of a hovered point's marker on screen, in pixels.
const HOVER_POINT_PIXELS = 10;

interface TreeHoverHighlightProps {
  topology: MeshTopology;
  showResult: boolean;
}

export function TreeHoverHighlight({
  topology,
  showResult,
}: TreeHoverHighlightProps) {
  const item = useModelStore((s) => s.highlightTreeItem);
  const bc = useShownGroups("bc");
  const load = useShownGroups("load");
  const tie = useShownGroups("tie");
  const contact = useShownGroups("contact");
  const coupling = useShownGroups("coupling");
  const { boundaryMeshTopo, nodeMap } = topology;

  const drawn = useMemo(() => {
    const hovered = hoveredBoundary({ bc, load, tie, contact, coupling }, item);
    if (!hovered || !boundaryMeshTopo) return null;
    // Entry by entry, as BcFaceHighlights draws them: one node set across
    // two surfaces could fill a triangle that bridges them. An entry saved
    // before point picks has no geometry and is a face or an edge; an edge's
    // nodes fill no triangle, so the face pass draws nothing for it.
    const isEdge = (e: { geometry?: string }) => e.geometry === "edge";
    const isPoint = (e: { geometry?: string }) => e.geometry === "point";
    const faces = hovered.entries
      .filter((e) => !isEdge(e) && !isPoint(e))
      .map((e) => ({
        key: e.key,
        positions: buildFacePositions(
          e.nodeIds,
          boundaryMeshTopo.triangles,
          nodeMap,
        ),
      }))
      .filter(
        (f): f is { key: string; positions: Float32Array } =>
          f.positions !== null,
      );
    const edges = hovered.entries
      .filter(isEdge)
      .flatMap(
        (e) => buildEdgePositions(e.nodeIds, boundaryMeshTopo, nodeMap) ?? [],
      );
    const points: [number, number, number][] = [];
    for (const id of hovered.entries
      .filter(isPoint)
      .flatMap((e) => e.nodeIds)) {
      const node = nodeMap.get(id);
      if (node) points.push([node.n.x, node.n.y, node.n.z]);
    }
    let spider: {
      point: [number, number, number];
      lines: Float32Array;
    } | null = null;
    const refId = hovered.refNodeId;
    const ref = refId === null ? undefined : nodeMap.get(refId);
    if (refId !== null && ref) {
      const gripped = new Set(hovered.entries.flatMap((e) => e.nodeIds));
      gripped.delete(refId);
      const lines: number[] = [];
      for (const id of gripped) {
        const node = nodeMap.get(id);
        if (node)
          lines.push(ref.n.x, ref.n.y, ref.n.z, node.n.x, node.n.y, node.n.z);
      }
      spider = {
        point: [ref.n.x, ref.n.y, ref.n.z],
        lines: new Float32Array(lines),
      };
    }
    return { faces, edges, points, spider };
  }, [item, bc, load, tie, contact, coupling, boundaryMeshTopo, nodeMap]);

  if (showResult || drawn === null) return null;
  return (
    <>
      {drawn.faces.map(({ key, positions }) => (
        <FaceOverlay
          key={key}
          name="tree-hover-face"
          positions={positions}
          color={HOVER_COLOR}
          opacity={0.55}
          renderOrder={6}
        />
      ))}
      {drawn.edges.length > 0 && (
        <EdgeOverlay
          name="tree-hover-edge"
          points={drawn.edges}
          color={HOVER_COLOR}
          opacity={0.9}
          renderOrder={6}
        />
      )}
      {[...drawn.points, ...(drawn.spider ? [drawn.spider.point] : [])].map(
        (point) => (
          <ScreenSized
            key={point.join(",")}
            position={point}
            pixels={HOVER_POINT_PIXELS}
          >
            <mesh
              name="tree-hover-point"
              // skipcq: JS-0455 -- typed React Three Fiber property
              renderOrder={7}
            >
              <sphereGeometry
                // skipcq: JS-0455 -- typed React Three Fiber property
                args={[1, 12, 10]}
              />
              {/* In the transparent pass, so the order puts it on top. */}
              <meshBasicMaterial
                color={HOVER_COLOR}
                // skipcq: JS-0455 -- typed React Three Fiber property
                depthTest={false}
                // skipcq: JS-0455 -- typed React Three Fiber property
                transparent
                opacity={1}
              />
            </mesh>
          </ScreenSized>
        ),
      )}
      {drawn.spider && drawn.spider.lines.length > 0 && (
        <lineSegments
          name="tree-hover-spider"
          // skipcq: JS-0455 -- typed React Three Fiber property
          renderOrder={7}
        >
          <bufferGeometry>
            <bufferAttribute
              // skipcq: JS-0455 -- typed React Three Fiber property
              attach="attributes-position"
              // skipcq: JS-0455 -- typed React Three Fiber property
              args={[drawn.spider.lines, 3]}
            />
          </bufferGeometry>
          <lineBasicMaterial
            color={HOVER_COLOR}
            // skipcq: JS-0455 -- typed React Three Fiber property
            depthTest={false}
          />
        </lineSegments>
      )}
    </>
  );
}
