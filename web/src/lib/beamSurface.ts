// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Beam bodies drawn as their own shape on the results (KOF-552): each vertex
// of a Beam body's CAD shape with the displacement and stress tensor the beam
// carries there (kofem_fem beam_surface), and the plotted field's value at
// it. The solid's legend and the beams' colours share one range.

import type { SolverResult } from "../store/resultsSlice";
import {
  bodyOfTriangle,
  type Element,
  type Node,
  type Property,
  type StepTessellation,
} from "../store/geometrySlice";
import type { ResultType } from "../store/resultsSlice";
import type { Material } from "../store/materialSlice";
import { beamSurface, tensorVonMises } from "../wasm/fem/kofem_wasm.js";
import {
  isStressField,
  principalStresses,
  STRESS_FIELDS,
} from "./stressFields";
import type { ResultRange } from "./resultField";

export interface BeamSurface {
  body: number;
  // x,y,z per vertex of the body's CAD shape, undeformed.
  positions: Float64Array;
  triangles: Uint32Array;
  displacements: Float64Array;
  // σxx σyy σzz τxy τyz τzx per vertex.
  stress: Float64Array;
}

// Values per vertex beamSurface returns: the displacement, then the tensor.
const SURFACE_VALUES = 9;

// A curved section's CAD vertices lie on the true curve, just outside the
// chords of its mesh, by far less than this share of its size.
const SECTION_TOLERANCE = 0.01;

const surfaces = new WeakMap<SolverResult, BeamSurface[]>();

// Every Beam body of the solved model, drawn as its CAD shape. Empty for a
// model without beams. A result carries the materials it was solved with; a
// result read from a file was solved with the file's own.
export function beamSurfaces(
  result: SolverResult,
  model: {
    nodes: readonly Node[];
    elements: readonly Element[];
    properties: readonly Property[];
    materials: readonly Material[];
    stepSurface: StepTessellation | null;
  },
): BeamSurface[] {
  const kept = surfaces.get(result);
  if (kept !== undefined) return kept;
  const properties = result.run?.properties ?? model.properties;
  const materials = result.run?.materials ?? model.materials;
  const beams = properties.filter(
    (p) =>
      p.beamBody !== undefined &&
      model.elements.some((e) => e.type === "CBEAM" && e.propertyId === p.id),
  );
  if (beams.length === 0) {
    surfaces.set(result, []);
    return [];
  }
  const rotations = result.rotations;
  if (!rotations)
    throw new Error(
      "the result has beams but no rotations: solve the model again to draw them",
    );
  if (!model.stepSurface)
    throw new Error("the model has beams but no CAD shape to draw them on");
  const shape = model.stepSurface;
  const built = beams.map((property) => {
    const beam = property.beamBody as NonNullable<Property["beamBody"]>;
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
    const { positions, triangles } = bodyShape(shape, property.id);
    const values = beamSurface(
      Float64Array.from(
        axis.flatMap((i) => {
          const node = model.nodes[i];
          return [node.x, node.y, node.z];
        }),
      ),
      Float64Array.from(beam.sectionVertices),
      Uint32Array.from(beam.sectionTriangles),
      material.young,
      material.poisson,
      Float64Array.from(dofs),
      positions,
      SECTION_TOLERANCE * beam.sectionSize,
    );
    const count = positions.length / 3;
    const displacements = new Float64Array(3 * count);
    const stress = new Float64Array(6 * count);
    for (let v = 0; v < count; v++) {
      displacements.set(
        values.subarray(SURFACE_VALUES * v, SURFACE_VALUES * v + 3),
        3 * v,
      );
      stress.set(
        values.subarray(SURFACE_VALUES * v + 3, SURFACE_VALUES * (v + 1)),
        6 * v,
      );
    }
    return {
      body: property.id,
      positions,
      triangles,
      displacements,
      stress,
    };
  });
  surfaces.set(result, built);
  return built;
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

// The body's triangles of the display tessellation, over its own vertices.
function bodyShape(
  shape: StepTessellation,
  body: number,
): { positions: Float64Array; triangles: Uint32Array } {
  const local = new Map<number, number>();
  const positions: number[] = [];
  const triangles: number[] = [];
  shape.triangles.forEach((triangle, t) => {
    if (bodyOfTriangle(shape, t) !== body) return;
    for (const vertex of triangle) {
      let at = local.get(vertex);
      if (at === undefined) {
        at = local.size;
        local.set(vertex, at);
        positions.push(...shape.points[vertex]);
      }
      triangles.push(at);
    }
  });
  if (triangles.length === 0)
    throw new Error(`beam body ${body} has no CAD shape to draw`);
  return {
    positions: Float64Array.from(positions),
    triangles: Uint32Array.from(triangles),
  };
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
