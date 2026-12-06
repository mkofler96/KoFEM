// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam elements (KOF-552): on the mesh, thin tubes on their axis inside the
// see-through CAD shape; on the results, each Beam body as its own CAD shape,
// deformed with the beam and coloured on the solid's scale (lib/beamSurface).

import { useCallback, useMemo } from "react";
import * as THREE from "three";
import type { ThreeEvent } from "@react-three/fiber";
import { useModelStore } from "../../store/modelStore";
import {
  computeResultRange,
  resultColor,
  resultFraction,
} from "../../lib/resultField";
import {
  beamSurfaceValues,
  withBeamRange,
  type BeamSurface,
} from "../../lib/beamSurface";
import { useBeamSurfaces } from "../../hooks/useBeamSurfaces";
import { useFemModule } from "../../hooks/useFemModule";

const SIDES = 12;
// Per section size: thin enough to stay inside the see-through CAD shape.
const AXIS_RADIUS = 0.08;
export const BEAM_COLOR = "#2b6cb0";
const MESH_COLOR = new THREE.Color(BEAM_COLOR);
// A field a beam does not carry (contact).
const NO_VALUE = new THREE.Color("#9aa0a6");

interface BeamLayerProps {
  deformScale: number;
  showResult: boolean;
  clippingPlanes: THREE.Plane[];
}

export function BeamLayer({
  deformScale,
  showResult,
  clippingPlanes,
}: BeamLayerProps) {
  const surfaces = useBeamSurfaces();
  const geometry = useBeamGeometry(showResult, surfaces, deformScale);
  const probing = useModelStore((s) => s.probing);
  const setPickedBeam = useModelStore((s) => s.setPickedBeam);
  // On the results a click on a beam picks it for the section-force diagram;
  // while probes are placed, clicks are theirs.
  const pick = useCallback(
    (event: ThreeEvent<MouseEvent>) => {
      if (event.faceIndex === undefined || event.faceIndex === null) return;
      event.stopPropagation();
      setPickedBeam(bodyAtTriangle(surfaces, event.faceIndex));
    },
    [surfaces, setPickedBeam],
  );
  if (!geometry) return null;
  return (
    <mesh
      name="beam-elements"
      geometry={geometry}
      onClick={showResult && !probing ? pick : undefined}
    >
      <meshStandardMaterial
        vertexColors
        side={THREE.DoubleSide}
        clippingPlanes={clippingPlanes}
      />
    </mesh>
  );
}

// The body whose surface holds triangle `index` of the drawn geometry, which
// lists the surfaces' triangles in order.
function bodyAtTriangle(
  surfaces: readonly BeamSurface[],
  index: number,
): number {
  let first = 0;
  for (const surface of surfaces) {
    const count = surface.triangles.length / 3;
    if (index < first + count) return surface.body;
    first += count;
  }
  throw new Error(
    `beam pick: triangle ${index} is past the ${first} triangles of the beam surfaces`,
  );
}

function useBeamGeometry(
  showResult: boolean,
  surfaces: readonly BeamSurface[],
  deformScale: number,
): THREE.BufferGeometry | null {
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const result = useModelStore((s) => s.result);
  const resultType = useModelStore((s) => s.resultType);
  const shellSurface = useModelStore((s) => s.shellSurface);
  const legendRange = useModelStore((s) => s.legendRange);
  const averaging = useModelStore((s) => s.resultAveraging);
  const { ready } = useFemModule();

  return useMemo(() => {
    if (!showResult || !result) return axisTubes(nodes, elements, properties);
    if (!ready || surfaces.length === 0) return null;
    const range =
      legendRange ??
      withBeamRange(
        computeResultRange(
          result,
          resultType,
          nodes,
          elements,
          properties,
          shellSurface,
          averaging,
        ),
        surfaces,
        resultType,
      );
    const positions: number[] = [];
    const colours: number[] = [];
    const indices: number[] = [];
    for (const surface of surfaces) {
      const first = positions.length / 3;
      const values = beamSurfaceValues(surface, resultType);
      values.forEach((value, v) => {
        for (let k = 0; k < 3; k++)
          positions.push(
            surface.positions[3 * v + k] +
              surface.displacements[3 * v + k] * deformScale,
          );
        const shade =
          !Number.isFinite(value) || !range
            ? NO_VALUE
            : resultColor(resultFraction(value, range.min, range.max));
        colours.push(shade.r, shade.g, shade.b);
      });
      for (const vertex of surface.triangles) indices.push(first + vertex);
    }
    return built(positions, colours, indices);
  }, [
    showResult,
    result,
    ready,
    surfaces,
    nodes,
    elements,
    properties,
    resultType,
    shellSurface,
    averaging,
    legendRange,
    deformScale,
  ]);
}

// The beam elements as thin tubes on their axis, undeformed.
function axisTubes(
  nodes: readonly { id: number; x: number; y: number; z: number }[],
  elements: readonly {
    id: number;
    type: string;
    nodeIds: number[];
    propertyId: number;
  }[],
  properties: readonly {
    id: number;
    beamBody?: { sectionSize: number };
  }[],
): THREE.BufferGeometry | null {
  const beams = elements.filter((e) => e.type === "CBEAM");
  if (beams.length === 0) return null;
  const at = new Map(nodes.map((n) => [n.id, n]));
  const sizeOf = new Map(
    properties.flatMap((p) =>
      p.beamBody ? [[p.id, p.beamBody.sectionSize] as const] : [],
    ),
  );
  const positions: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  for (const beam of beams) {
    const size = sizeOf.get(beam.propertyId);
    if (size === undefined)
      throw new Error(
        `beam element ${beam.id} belongs to body ${beam.propertyId}, which has no beam axis — the mesh is inconsistent`,
      );
    const radius = size * AXIS_RADIUS;
    const ends = beam.nodeIds.map((id) => {
      const node = at.get(id);
      if (!node)
        throw new Error(`beam element ${beam.id} uses missing node ${id}`);
      return new THREE.Vector3(node.x, node.y, node.z);
    });
    const axis = ends[1].clone().sub(ends[0]).normalize();
    const helper =
      Math.abs(axis.x) < 0.9
        ? new THREE.Vector3(1, 0, 0)
        : new THREE.Vector3(0, 1, 0);
    const across = new THREE.Vector3().crossVectors(axis, helper).normalize();
    const third = new THREE.Vector3().crossVectors(axis, across);
    const first = positions.length / 3;
    for (const end of ends)
      for (let side = 0; side < SIDES; side++) {
        const angle = (2 * Math.PI * side) / SIDES;
        const ring = across
          .clone()
          .multiplyScalar(Math.cos(angle) * radius)
          .addScaledVector(third, Math.sin(angle) * radius)
          .add(end);
        positions.push(ring.x, ring.y, ring.z);
        colours.push(MESH_COLOR.r, MESH_COLOR.g, MESH_COLOR.b);
      }
    for (let side = 0; side < SIDES; side++) {
      const next = (side + 1) % SIDES;
      const [p, q] = [first + side, first + next];
      const [r, t] = [first + SIDES + side, first + SIDES + next];
      indices.push(p, q, t, p, t, r);
    }
  }
  return built(positions, colours, indices);
}

function built(
  positions: number[],
  colours: number[],
  indices: number[],
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(positions, 3),
  );
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
