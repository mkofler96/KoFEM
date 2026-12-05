// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from "three";
import type {
  Element,
  Node,
  Property,
  ResultType,
  SolverResult,
} from "../store/modelStore";
import {
  cornerCount,
  isStressField,
  principalStresses,
  STRESS_FIELDS,
  type ShellSurface,
  type StressField,
} from "./stressFields";
import { isContactField, type ContactField } from "./contact";
import { isPlaneField, planeFieldOf } from "./planeResult";
import { RESULT_TYPES } from "../store/resultsSlice";
import { packElements, packStressTensors } from "./resultStatistics";
import {
  nodalRecovery,
  nodalRecoveryCorners,
  nodalVonMises,
} from "../wasm/fem/kofem_wasm.js";

// Maps a normalized scalar t ∈ [0,1] to the viewport result color: blue (low)
// → red (high).  Must stay identical to MeshScene's vertex coloring so the
// colorbar legend matches what is drawn on the mesh.
export function resultColor(t: number): THREE.Color {
  return new THREE.Color().setHSL(0.667 * (1 - t), 1, 0.5);
}

// The bodies a result was solved with: a shell facet's thickness is part of
// its weight in the fit at its nodes. A result loaded from a file has no
// run; the file's own properties are the ones it was solved with.
function solvedProperties(
  result: SolverResult,
  properties: Property[],
): Property[] {
  return result.run?.properties ?? properties;
}

// The von Mises stress at the nodes, or null when the result carries none:
// taken of the stress tensors recovered at each node
// (kofem_fem::nodal_von_mises, KOF-555), on a model with shells the worse of
// its top and bottom surfaces, as a facet's own value is.
export function nodeVonMisesField(
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
): Float64Array | null {
  if (elements.length === 0 || nodes.length === 0) return null;
  if (!result.stress)
    return result.vonMises
      ? savedVonMisesField(result.vonMises, result, nodes, elements, properties)
      : null;
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  const { tensors, surfaces } = packStressTensors(
    result.stress,
    elements,
    packed.familyOrder,
  );
  return nodalVonMises(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    tensors,
    surfaces,
  );
}

// A result saved before it carried stress tensors (KOF-447) holds one von
// Mises value per element, and those values are what it recovers at the
// nodes (kofem_fem::nodal_recovery). Next to a neutral plane such a fit can
// dip below zero, which the tensors avoid; such a file has none to recover.
function savedVonMisesField(
  vonMises: Float64Array,
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
): Float64Array {
  if (vonMises.length !== elements.length)
    throw new Error(
      `von Mises result carries ${vonMises.length} values for ${elements.length} elements — the result is stale or belongs to a different mesh`,
    );
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  return nodalRecovery(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    Float64Array.from(packed.familyOrder, (e) => vonMises[e]),
  );
}

// The stress component or principal stress on `surface` at the nodes, or null
// when the result carries no stress tensors (KOF-447).
export function nodeStressField(
  result: SolverResult,
  field: StressField,
  surface: ShellSurface,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
): Float64Array | null {
  if (!result.stress || elements.length === 0 || nodes.length === 0)
    return null;
  const tensors = result.stress[surface];
  // Each element's first corner tensor, six values per corner, corners in
  // each element's node order.
  const offsets: number[] = [];
  let corners = 0;
  for (const element of elements) {
    offsets.push(6 * corners);
    corners += cornerCount(element);
  }
  if (tensors.length !== 6 * corners)
    throw new Error(
      `the stress result carries ${tensors.length / 6} element corners for a mesh of ${corners} — the result is stale or belongs to a different mesh`,
    );
  const index = STRESS_FIELDS.indexOf(field);
  // A corner's value: the component, or the principal stress of the corner's
  // tensor, taken to the node as von Mises is.
  const which = field === "Max principal stress σ1" ? 0 : 2;
  const atCorner = (offset: number) =>
    index < 6
      ? tensors[offset + index]
      : principalStresses(tensors, offset)[which];
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  const values = new Float64Array(corners);
  let at = 0;
  for (const e of packed.familyOrder)
    for (let k = 0; k < cornerCount(elements[e]); k++)
      values[at++] = atCorner(offsets[e] + 6 * k);
  return nodalRecoveryCorners(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    values,
  );
}

// The out-of-plane σzz or εzz of a 2D result at the nodes (KOF-522), or null
// when the result carries none: one value per triangle corner, recovered as
// the stress components are.
function nodePlaneField(
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
): Float64Array | null {
  const plane = result.plane;
  if (!plane || elements.length === 0 || nodes.length === 0) return null;
  const offsets: number[] = [];
  let corners = 0;
  for (const element of elements) {
    offsets.push(corners);
    corners += cornerCount(element);
  }
  if (plane.outOfPlane.length !== corners)
    throw new Error(
      `the out-of-plane result carries ${plane.outOfPlane.length} element corners for a mesh of ${corners} — the result is stale or belongs to a different mesh`,
    );
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  const values = new Float64Array(corners);
  let at = 0;
  for (const e of packed.familyOrder)
    for (let k = 0; k < cornerCount(elements[e]); k++)
      values[at++] = plane.outOfPlane[offsets[e] + k];
  return nodalRecoveryCorners(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    values,
  );
}

export interface ResultRange {
  min: number;
  max: number;
}

// Position of `value` inside [min, max], as the t that resultColor expects.
// Clamped, so a value outside a manually narrowed legend range saturates at the
// end colour instead of wrapping back through the map.
export function resultFraction(
  value: number,
  min: number,
  max: number,
): number {
  const span = max - min;
  // Div-by-zero guard: a uniform field has zero span, and everything then sits
  // at the bottom of the map.
  if (span <= 0) return 0;
  return Math.min(1, Math.max(0, (value - min) / span));
}

// The plotted field per node, in node order: a displacement component or
// magnitude, or the recovered von Mises stress. The result surface's
// colours, the legend's range and the section cut all read it, so they cannot
// disagree. Null when von Mises is requested and the result carries none.
// The Rust module must be loaded first (loadFemModule) for the stress fields.
export function nodalResultValues(
  result: SolverResult,
  resultType: ResultType,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  surface: ShellSurface,
): Float64Array | null {
  const disp = result.displacements;
  if (disp.length !== nodes.length * 3)
    throw new Error(
      `displacement result carries ${disp.length} values for ${nodes.length} nodes (expected ${nodes.length * 3}) — the result is stale or belongs to a different mesh`,
    );
  if (isContactField(resultType))
    return nodeContactField(result, resultType, nodes);
  if (resultType === "Von Mises stress")
    return nodeVonMisesField(result, nodes, elements, properties);
  if (isPlaneField(resultType))
    return nodePlaneField(result, nodes, elements, properties);
  if (isStressField(resultType))
    return nodeStressField(
      result,
      resultType,
      surface,
      nodes,
      elements,
      properties,
    );
  const values = new Float64Array(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    const ux = disp[i * 3],
      uy = disp[i * 3 + 1],
      uz = disp[i * 3 + 2];
    values[i] =
      resultType === "Ux"
        ? ux
        : resultType === "Uy"
          ? uy
          : resultType === "Uz"
            ? uz
            : Math.sqrt(ux * ux + uy * uy + uz * uz);
  }
  return values;
}

// A contact field over the mesh nodes: the slave nodes' pressure or touching
// status, zero on every other node. Null for a result without contact.
function nodeContactField(
  result: SolverResult,
  field: ContactField,
  nodes: Node[],
): Float64Array | null {
  const contact = result.contact;
  if (!contact) return null;
  const indexOf = new Map(nodes.map((node, index) => [node.id, index]));
  const values = new Float64Array(nodes.length);
  contact.nodeIds.forEach((id, k) => {
    const index = indexOf.get(id);
    if (index === undefined)
      throw new Error(
        `contact result names node ${id}, which the mesh does not have — the result belongs to a different mesh`,
      );
    values[index] =
      field === "Contact pressure" ? contact.pressure[k] : contact.closed[k];
  });
  return values;
}

// Whether the result carries `resultType`: a stress field only from a solve
// that returned stresses, a contact field only from a contact solve.
export function resultCarriesField(
  result: SolverResult,
  resultType: ResultType,
): boolean {
  if (isContactField(resultType)) return !!result.contact;
  if (resultType === "Von Mises stress") return !!result.vonMises;
  if (isStressField(resultType)) return !!result.stress;
  if (isPlaneField(resultType))
    return (
      !!result.plane && planeFieldOf(result.plane.idealisation) === resultType
    );
  return true;
}

// The fields a result offers: the contact fields only where it solved a
// contact, the out-of-plane field of a 2D result's own idealisation only.
export function resultTypesOf(
  result: Pick<SolverResult, "contact" | "plane"> | null,
): ResultType[] {
  return RESULT_TYPES.filter((type) =>
    isContactField(type)
      ? !!result?.contact
      : isPlaneField(type)
        ? !!result?.plane && planeFieldOf(result.plane.idealisation) === type
        : true,
  );
}

// Min/max of the selected scalar field over all nodes.  Returns null when the
// field cannot be computed (e.g. Von Mises requested but unavailable).
export function computeResultRange(
  result: SolverResult,
  resultType: ResultType,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  surface: ShellSurface,
): ResultRange | null {
  if (nodes.length === 0) return null;
  const values = nodalResultValues(
    result,
    resultType,
    nodes,
    elements,
    properties,
    surface,
  );
  if (!values) return null;
  let min = Infinity,
    max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

export function resultFieldSymbol(resultType: ResultType): string {
  // "Normal stress σxx" → "σxx", "Max principal stress σ1" → "σ1".
  if (isStressField(resultType) || isPlaneField(resultType))
    return resultType.split(" ").at(-1) as string;
  if (resultType === "Contact pressure") return "p_c";
  if (resultType === "Contact status") return "touching";
  return resultType === "Von Mises stress"
    ? "σ_vm"
    : resultType === "Displacement (magnitude)"
      ? "|U|"
      : resultType;
}

// Canonical unit system is N · mm · MPa: displacements come out in mm and
// stresses and contact pressure in MPa (force/area = N/mm²). The contact
// status (1 touching, 0 apart) and a 2D result's strain εzz have no unit.
export type ResultUnit = "MPa" | "mm" | "";

export function resultUnit(resultType: ResultType): ResultUnit {
  if (
    resultType === "Contact status" ||
    resultType === "Out-of-plane strain εzz"
  )
    return "";
  return resultType === "Von Mises stress" ||
    isStressField(resultType) ||
    resultType === "Out-of-plane stress σzz" ||
    resultType === "Contact pressure"
    ? "MPa"
    : "mm";
}
