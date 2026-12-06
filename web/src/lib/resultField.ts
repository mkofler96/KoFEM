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
import { packElements } from "./resultStatistics";
import { nodalRecovery, nodalRecoveryCorners } from "../wasm/fem/kofem_wasm.js";
import { tr } from "../i18n/useLocale";
import { resultsMessages } from "../i18n/messages/results";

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

// The von Mises stress at the nodes, or null when the result carries none.
export function nodeVonMisesField(
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
): Float64Array | null {
  if (!result.vonMises || elements.length === 0 || nodes.length === 0)
    return null;
  const vm = result.vonMises;
  if (vm.length !== elements.length)
    throw new Error(
      `von Mises result carries ${vm.length} values for ${elements.length} elements — the result is stale or belongs to a different mesh`,
    );
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  // Recovered at the nodes by a patch fit to the element centroids
  // (kofem_fem::nodal_recovery, KOF-532).
  return nodalRecovery(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    Float64Array.from(packed.familyOrder, (e) => vm[e]),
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
  const values = new Float64Array(
    packed.familyOrder.reduce((n, e) => n + cornerCount(elements[e]), 0),
  );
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
  const values = new Float64Array(
    packed.familyOrder.reduce((n, e) => n + cornerCount(elements[e]), 0),
  );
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

export function hasNodalValue(value: number): boolean {
  return !Number.isNaN(value);
}

// Min/max over the nodes that have a value. Throws when none has one: a field
// of only element-less nodes is not a field.
export function nodalRange(values: Float64Array): ResultRange {
  let min = Infinity,
    max = -Infinity;
  for (const value of values) {
    if (!hasNodalValue(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  if (min > max) throw new Error(tr(resultsMessages).noNodalValue);
  return { min, max };
}

// The plotted field per node, in node order: a displacement component or
// magnitude, or the recovered von Mises stress. The result surface's
// colours, the legend's range and the section cut all read it, so they cannot
// disagree. A stress field has no value (NaN) at a node no element uses
// (kofem_fem::nodal_recovery); a NaN at any other node is refused here, so a
// reader that skips one (hasNodalValue) skips only such a node. Null when von
// Mises is requested and the result carries none. The Rust module must be
// loaded first (loadFemModule) for the stress fields.
export function nodalResultValues(
  result: SolverResult,
  resultType: ResultType,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  surface: ShellSurface,
): Float64Array | null {
  const values = plottedValues(
    result,
    resultType,
    nodes,
    elements,
    properties,
    surface,
  );
  if (values === null) return null;
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  // A beam's stress lies on its section, not on its axis nodes (KOF-552).
  const stressField =
    isContactField(resultType) ||
    resultType === "Von Mises stress" ||
    isPlaneField(resultType) ||
    isStressField(resultType);
  for (const element of elements) {
    if (stressField && element.type === "CBEAM") continue;
    for (const id of element.nodeIds) {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(
          `element ${element.id} uses node ${id}, which the mesh does not have`,
        );
      if (!hasNodalValue(values[i]))
        throw new Error(
          `the plotted field has no value at node ${id}, which element ${element.id} uses — the result is broken`,
        );
    }
  }
  return values;
}

function plottedValues(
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

// Min/max of the selected scalar field over the nodes that have a value.
// Returns null when the field cannot be computed (e.g. Von Mises requested but
// unavailable).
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
  return nodalRange(values);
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
