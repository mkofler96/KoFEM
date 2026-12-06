// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// The beam elements of Beam bodies (KOF-552) as tubes on their axis: thin,
// inside the body's see-through CAD shape, on the mesh; as thick as the
// section on the results, deformed and coloured on the same scale as the
// solid parts. A beam node without a value of the shown field (a stress the
// beam's section carries, not its axis) is drawn grey, as "no value".

import { useMemo } from "react";
import * as THREE from "three";
import { useModelStore } from "../../store/modelStore";
import {
  nodalRange,
  nodalResultValues,
  resultFraction,
} from "../../lib/resultField";
import { useFemModule } from "../../hooks/useFemModule";

// Segments around a tube.
const SIDES = 12;
// A tube's radius per section size: a line through the see-through shape on
// the mesh, the section's half-width on the results.
const AXIS_RADIUS = 0.08;
const RESULT_RADIUS = 0.5;
const MESH_COLOR = new THREE.Color("#2b6cb0");
const NO_VALUE = new THREE.Color("#9aa0a6");

type Vec3 = [number, number, number];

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
  const nodes = useModelStore((s) => s.nodes);
  const elements = useModelStore((s) => s.elements);
  const properties = useModelStore((s) => s.properties);
  const result = useModelStore((s) => s.result);
  const resultType = useModelStore((s) => s.resultType);
  const shellSurface = useModelStore((s) => s.shellSurface);
  const legendRange = useModelStore((s) => s.legendRange);
  const { ready } = useFemModule();

  const geometry = useMemo(() => {
    const beams = elements.filter((e) => e.type === "CBEAM");
    if (beams.length === 0) return null;
    const index = new Map(nodes.map((n, i) => [n.id, i]));
    const field = showResult && result && ready ? result : null;
    // A remesh can replace the nodes before the result is dropped; drawing
    // displacements against other nodes would draw a wrong shape.
    if (field && field.displacements.length !== nodes.length * 3) return null;
    const values = field
      ? nodalResultValues(
          field,
          resultType,
          nodes,
          elements,
          properties,
          shellSurface,
        )
      : null;
    if (field && !values) return null;
    const range = values ? (legendRange ?? nodalRange(values)) : null;
    const sizeOf = new Map(
      properties.flatMap((p) =>
        p.beamBody ? [[p.id, p.beamBody.sectionSize] as const] : [],
      ),
    );

    // The node where it is drawn: deformed on the results, as meshed on
    // the mesh.
    const position = (id: number): Vec3 => {
      const at = index.get(id) as number;
      const node = nodes[at];
      if (!field) return [node.x, node.y, node.z];
      const moved = field.displacements;
      return [
        node.x + moved[3 * at] * deformScale,
        node.y + moved[3 * at + 1] * deformScale,
        node.z + moved[3 * at + 2] * deformScale,
      ];
    };
    const colour = (id: number): THREE.Color => {
      if (!values || !range) return MESH_COLOR;
      const value = values[index.get(id) as number];
      if (!Number.isFinite(value)) return NO_VALUE;
      const shade = new THREE.Color();
      shade.setHSL(
        0.667 * (1 - resultFraction(value, range.min, range.max)),
        1,
        0.5,
      );
      return shade;
    };

    const positions: number[] = [];
    const colours: number[] = [];
    const indices: number[] = [];
    for (const beam of beams) {
      const size = sizeOf.get(beam.propertyId);
      if (size === undefined)
        throw new Error(
          `beam element ${beam.id} belongs to body ${beam.propertyId}, which has no beam axis — the mesh is inconsistent`,
        );
      const radius = size * (field ? RESULT_RADIUS : AXIS_RADIUS);
      const [a, b] = beam.nodeIds;
      const ends = [position(a), position(b)];
      const axis = new THREE.Vector3(...ends[1]).sub(
        new THREE.Vector3(...ends[0]),
      );
      if (axis.lengthSq() === 0) continue;
      axis.normalize();
      const helper =
        Math.abs(axis.x) < 0.9
          ? new THREE.Vector3(1, 0, 0)
          : new THREE.Vector3(0, 1, 0);
      const across = new THREE.Vector3().crossVectors(axis, helper).normalize();
      const third = new THREE.Vector3().crossVectors(axis, across);
      const first = positions.length / 3;
      ends.forEach((end, k) => {
        const shade = colour(beam.nodeIds[k]);
        for (let side = 0; side < SIDES; side++) {
          const angle = (2 * Math.PI * side) / SIDES;
          const cos = Math.cos(angle) * radius;
          const sin = Math.sin(angle) * radius;
          positions.push(
            end[0] + across.x * cos + third.x * sin,
            end[1] + across.y * cos + third.y * sin,
            end[2] + across.z * cos + third.z * sin,
          );
          colours.push(shade.r, shade.g, shade.b);
        }
      });
      for (let side = 0; side < SIDES; side++) {
        const next = (side + 1) % SIDES;
        const [p, q] = [first + side, first + next];
        const [r, t] = [first + SIDES + side, first + SIDES + next];
        indices.push(p, q, t, p, t, r);
      }
    }
    const built = new THREE.BufferGeometry();
    built.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    built.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
    built.setIndex(indices);
    built.computeVertexNormals();
    return built;
  }, [
    nodes,
    elements,
    properties,
    result,
    resultType,
    shellSurface,
    legendRange,
    showResult,
    deformScale,
    ready,
  ]);

  if (!geometry) return null;
  return (
    <mesh name="beam-elements" geometry={geometry}>
      <meshStandardMaterial
        vertexColors
        side={THREE.DoubleSide}
        clippingPlanes={clippingPlanes}
      />
    </mesh>
  );
}
