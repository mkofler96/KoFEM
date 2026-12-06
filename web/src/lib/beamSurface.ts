// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam bodies drawn as their own shape on the results (KOF-552): the section
// swept along the axis, each vertex with the displacement and stress tensor
// the beam carries there (kofem_fem beam_shape), and the plotted field's
// value at it. The solid's legend and the beams' colours share one range.

import type { SolverResult } from "../store/resultsSlice";
import type { Element, Node, Property } from "../store/geometrySlice";
import type { ResultType } from "../store/resultsSlice";
import type { Material } from "../store/materialSlice";
import type { BeamBody } from "./beamBodies";
import { beamShape, tensorVonMises } from "../wasm/fem/kofem_wasm.js";
import {
  isStressField,
  principalStresses,
  STRESS_FIELDS,
} from "./stressFields";
import type { ResultRange } from "./resultField";

export interface BeamSurface {
  body: number;
  // x,y,z per vertex of the swept section, undeformed.
  positions: Float64Array;
  triangles: Uint32Array;
  displacements: Float64Array;
  // σxx σyy σzz τxy τyz τzx per vertex.
  stress: Float64Array;
}

const surfaces = new WeakMap<SolverResult, BeamSurface[]>();

// Every Beam body of the solved model, drawn as its CAD shape. Empty for a
// model without beams.
export interface SolvedModel {
  nodes: readonly Node[];
  elements: readonly Element[];
  properties: readonly Property[];
  materials: readonly Material[];
}

export function beamSurfaces(
  result: SolverResult,
  model: SolvedModel,
): BeamSurface[] {
  const kept = surfaces.get(result);
  if (kept !== undefined) return kept;
  const built = solvedBeams(result, model).map(
    ({ property, beam, material, points, dofs }) => {
      const shape = beamShape(
        points,
        Float64Array.from(beam.sectionVertices),
        Uint32Array.from(beam.sectionTriangles),
        material.young,
        material.poisson,
        dofs,
      );
      try {
        return {
          body: property.id,
          positions: shape.positions,
          triangles: shape.triangles,
          displacements: shape.displacements,
          stress: shape.stress,
        };
      } finally {
        shape.free();
      }
    },
  );
  surfaces.set(result, built);
  return built;
}

// One solved Beam body: its axis nodes from its start to its end (x,y,z
// each) and their six displacements each (u, v, w, θx, θy, θz), as the Rust
// module's beamShape and beamForceDiagram take them.
export interface SolvedBeamBody {
  property: Property;
  beam: BeamBody;
  material: Material;
  points: Float64Array;
  dofs: Float64Array;
}

// Every Beam body of the solved model. A result carries the materials it was
// solved with; a result read from a file was solved with the file's own.
export function solvedBeams(
  result: SolverResult,
  model: SolvedModel,
): SolvedBeamBody[] {
  const properties = result.run?.properties ?? model.properties;
  const materials = result.run?.materials ?? model.materials;
  const beams = properties.filter(
    (p) =>
      p.beamBody !== undefined &&
      model.elements.some((e) => e.type === "CBEAM" && e.propertyId === p.id),
  );
  if (beams.length === 0) return [];
  const rotations = result.rotations;
  if (!rotations)
    throw new Error(
      "the result has beams but no rotations: solve the model again to draw them",
    );
  return beams.map((property) => {
    const beam = property.beamBody as BeamBody;
    const material = materials.find((m) => m.id === property.materialId);
    if (material === undefined)
      throw new Error(
        `beam body ${property.id} names material ${property.materialId}, which the model does not have`,
      );
    const axis = axisNodes(property.id, beam.start, beam.direction, model);
    const dofs = axis.flatMap((i) => {
      const turn = [0, 1, 2].map((k) => rotations[3 * i + k]);
      if (turn.some((value) => !Number.isFinite(value)))
        throw new Error(
          `beam body ${property.id}: node ${model.nodes[i].id} has no rotation in the result`,
        );
      return [
        result.displacements[3 * i],
        result.displacements[3 * i + 1],
        result.displacements[3 * i + 2],
        ...turn,
      ];
    });
    return {
      property,
      beam,
      material,
      points: Float64Array.from(
        axis.flatMap((i) => {
          const node = model.nodes[i];
          return [node.x, node.y, node.z];
        }),
      ),
      dofs: Float64Array.from(dofs),
    };
  });
}

// The body's axis nodes (model indices), from its start to its end.
function axisNodes(
  body: number,
  start: readonly number[],
  direction: readonly number[],
  model: { nodes: readonly Node[]; elements: readonly Element[] },
): number[] {
  const index = new Map(model.nodes.map((node, i) => [node.id, i]));
  const ids = new Set(
    model.elements
      .filter((e) => e.type === "CBEAM" && e.propertyId === body)
      .flatMap((e) => e.nodeIds),
  );
  const axial = (i: number) => {
    const node = model.nodes[i];
    return (
      (node.x - start[0]) * direction[0] +
      (node.y - start[1]) * direction[1] +
      (node.z - start[2]) * direction[2]
    );
  };
  return [...ids]
    .map((id) => {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(
          `beam body ${body} uses node ${id}, which the mesh does not have`,
        );
      return i;
    })
    .sort((a, b) => axial(a) - axial(b));
}

// The plotted field at each vertex of a beam surface: NaN for a field a beam
// does not carry (contact, the out-of-plane field of a 2D model).
export function beamSurfaceValues(
  surface: BeamSurface,
  resultType: ResultType,
): Float64Array {
  const count = surface.positions.length / 3;
  const { displacements, stress } = surface;
  if (resultType === "Von Mises stress") return tensorVonMises(stress);
  if (isStressField(resultType)) {
    const component = STRESS_FIELDS.indexOf(resultType);
    const which = resultType === "Max principal stress σ1" ? 0 : 2;
    return Float64Array.from({ length: count }, (_, v) =>
      component < 6
        ? stress[6 * v + component]
        : principalStresses(stress, 6 * v)[which],
    );
  }
  const axis =
    resultType === "Ux"
      ? 0
      : resultType === "Uy"
        ? 1
        : resultType === "Uz"
          ? 2
          : null;
  if (resultType === "Displacement (magnitude)" || axis !== null)
    return Float64Array.from({ length: count }, (_, v) => {
      const [ux, uy, uz] = displacements.subarray(3 * v, 3 * v + 3);
      return axis === null ? Math.hypot(ux, uy, uz) : [ux, uy, uz][axis];
    });
  return new Float64Array(count).fill(Number.NaN);
}

// `range` widened to the beams' values of the field.
export function withBeamRange(
  range: ResultRange | null,
  beams: readonly BeamSurface[],
  resultType: ResultType,
): ResultRange | null {
  let widened = range;
  for (const surface of beams)
    for (const value of beamSurfaceValues(surface, resultType)) {
      if (!Number.isFinite(value)) continue;
      widened = widened
        ? {
            min: Math.min(widened.min, value),
            max: Math.max(widened.max, value),
          }
        : { min: value, max: value };
    }
  return widened;
}
