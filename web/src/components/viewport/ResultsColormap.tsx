// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Results overlay: the deformed boundary surface vertex-coloured by the
// selected result field (displacement components / magnitude, von Mises).
// Each face is coloured with its own element's values at its corners, so a
// plot that leaves the elements unaveraged shows the jumps between them
// (KOF-428). Mounted only in results mode.

import { useMemo } from "react";
import * as THREE from "three";
import type { ThreeEvent } from "@react-three/fiber";
import { useModelStore } from "../../store/modelStore";
import {
  fieldRange,
  plottedField,
  resultFraction,
  valueAtElementNode,
} from "../../lib/resultField";
import type { Element } from "../../store/modelStore";
import type { MeshTopology } from "./useMeshTopology";
import { useFemModule } from "../../hooks/useFemModule";
import { useBeamSurfaces } from "../../hooks/useBeamSurfaces";
import { withBeamRange } from "../../lib/beamSurface";

interface ResultsColormapProps {
  topology: MeshTopology;
  deformScale: number;
  onFacePick?: (e: ThreeEvent<MouseEvent>) => void;
  // The section plane's clipping plane (SectionLayer draws the cut), or none.
  clippingPlanes: THREE.Plane[];
  // The Wireframe representation (KOF-631): the surface drawn as its
  // triangles' edges in the field's colours, so the plot can be seen through.
  wireframe: boolean;
}

export function ResultsColormap({
  topology,
  deformScale,
  onFacePick,
  clippingPlanes,
  wireframe,
}: ResultsColormapProps) {
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const result = useModelStore((s) => s.result);
  const resultType = useModelStore((s) => s.resultType);
  const shellSurface = useModelStore((s) => s.shellSurface);
  const averaging = useModelStore((s) => s.resultAveraging);
  const legendRange = useModelStore((s) => s.legendRange);
  const { ready } = useFemModule();
  const beams = useBeamSurfaces();

  const {
    nodeMap,
    boundaryQuadFaceIds,
    boundaryTriFaceIds,
    boundaryQuadFaceElements,
    boundaryTriFaceElements,
  } = topology;

  const deformedSurface = useMemo(() => {
    if (!result || !ready) return null;
    const hasQuads = boundaryQuadFaceIds.length > 0;
    const hasTris = boundaryTriFaceIds.length > 0;
    if (!hasQuads && !hasTris) return null;

    const disp = result.displacements;
    // A remesh can change the node count/ids after a solve completes but
    // before `result` is invalidated. Rendering `disp` against a mismatched
    // nodeMap would silently zero-fill out-of-range nodes and draw a
    // plausible-looking but wrong colormap/deformed shape — bail instead.
    if (disp.length !== nodeMap.size * 3) return null;

    // The plotted field, as the legend and the section cut read it.
    // `SolverResult.vonMises` is optional, so an analysis file written before
    // the field existed legitimately lacks it: null then, and nothing is drawn
    // rather than a uniform colour that reads as a valid result. ResultsPanel
    // already reports "Stress data not available — re-run the solver".
    const field = plottedField(
      result,
      resultType,
      nodes,
      elements,
      properties,
      shellSurface,
      averaging,
    );
    const range = field && withBeamRange(fieldRange(field), beams, resultType);
    if (!field || !range) return null;
    // Manual legend limits colour the mesh too, otherwise the colorbar would
    // read against a different scale than the surface it annotates.
    const colorMin = legendRange ? legendRange.min : range.min;
    const colorMax = legendRange ? legendRange.max : range.max;
    const elementIndex = new Map(elements.map((element, e) => [element, e]));
    const indexOf = (element: Element) => {
      const owner = elementIndex.get(element);
      if (owner === undefined)
        throw new Error(
          `a boundary face belongs to element ${element.id}, which the model does not have`,
        );
      return owner;
    };

    const positions: number[] = [];
    const colors: number[] = [];

    const deformedPos = (id: number): [number, number, number] => {
      const { n, i } = nodeMap.get(id)!;
      return [
        n.x + disp[i * 3] * deformScale,
        n.y + disp[i * 3 + 1] * deformScale,
        n.z + disp[i * 3 + 2] * deformScale,
      ];
    };
    const nodeColor = (
      owner: number,
      element: Element,
      id: number,
    ): [number, number, number] => {
      const value = valueAtElementNode(field, owner, element, id);
      const frac = resultFraction(value, colorMin, colorMax);
      const color = new THREE.Color();
      color.setHSL(0.667 * (1 - frac), 1, 0.5);
      return [color.r, color.g, color.b];
    };

    boundaryQuadFaceIds.forEach(([a, b, c_, dd], f) => {
      const element = boundaryQuadFaceElements[f];
      const owner = indexOf(element);
      const pa = deformedPos(a),
        pb = deformedPos(b),
        pc = deformedPos(c_),
        pd = deformedPos(dd);
      const ca = nodeColor(owner, element, a),
        cb = nodeColor(owner, element, b),
        cc = nodeColor(owner, element, c_),
        cd = nodeColor(owner, element, dd);
      positions.push(...pa, ...pb, ...pc, ...pa, ...pc, ...pd);
      colors.push(...ca, ...cb, ...cc, ...ca, ...cc, ...cd);
    });
    boundaryTriFaceIds.forEach(([a, b, c_], f) => {
      const element = boundaryTriFaceElements[f];
      const owner = indexOf(element);
      const pa = deformedPos(a),
        pb = deformedPos(b),
        pc = deformedPos(c_);
      const ca = nodeColor(owner, element, a),
        cb = nodeColor(owner, element, b),
        cc = nodeColor(owner, element, c_);
      positions.push(...pa, ...pb, ...pc);
      colors.push(...ca, ...cb, ...cc);
    });

    return {
      positions: new Float32Array(positions),
      colors: new Float32Array(colors),
    };
  }, [
    ready,
    result,
    resultType,
    properties,
    shellSurface,
    averaging,
    legendRange,
    elements,
    boundaryQuadFaceIds,
    boundaryTriFaceIds,
    boundaryQuadFaceElements,
    boundaryTriFaceElements,
    nodeMap,
    nodes,
    deformScale,
    beams,
  ]);

  if (!deformedSurface) return null;

  return (
    <mesh name="result-surface" onClick={onFacePick}>
      <bufferGeometry>
        <bufferAttribute
          attach="attributes-position"
          args={[deformedSurface.positions, 3]}
        />
        <bufferAttribute
          attach="attributes-color"
          args={[deformedSurface.colors, 3]}
        />
      </bufferGeometry>
      <meshStandardMaterial
        vertexColors
        side={THREE.DoubleSide}
        clippingPlanes={clippingPlanes}
        wireframe={wireframe}
      />
    </mesh>
  );
}
