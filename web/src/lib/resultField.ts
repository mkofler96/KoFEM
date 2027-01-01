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
import {
  isPlaneField,
  planeFieldOf,
  triangleOrderOf,
  type PlaneField,
} from "./planeResult";
import { axisAcross } from "./planeBasis";
import { RESULT_TYPES } from "../store/resultsSlice";
import {
  fromFamilyOrder,
  packElements,
  toFamilyOrder,
} from "./resultStatistics";
import type { ResultAveraging } from "./resultAveraging";
export {
  AVERAGING_METHODS,
  DEFAULT_AVERAGING,
  type AveragingMethod,
  type ResultAveraging,
} from "./resultAveraging";
import {
  elementNodalField,
  elementNodalVonMises,
  tensorVonMises,
} from "../wasm/fem/kofem_wasm.js";
import { tr } from "../i18n/useLocale";
import { resultsMessages } from "../i18n/messages/results";

// Maps a normalized scalar t ∈ [0,1] to the viewport result color: blue (low)
// → red (high).  Must stay identical to MeshScene's vertex coloring so the
// colorbar legend matches what is drawn on the mesh.
export function resultColor(t: number): THREE.Color {
  return new THREE.Color().setHSL(0.667 * (1 - t), 1, 0.5);
}

// The bodies a result was solved with: a shell facet's thickness is part of
// its weight in the average at its nodes. A result loaded from a file has no
// run; the file's own properties are the ones it was solved with.
function solvedProperties(
  result: SolverResult,
  properties: Property[],
): Property[] {
  return result.run?.properties ?? properties;
}

// The plotted field (KOF-428): each element's value at each of its nodes,
// element e's k-th node at elementValues[offsets[e] + k], the elements in
// model order. A displacement or contact field is given at the nodes by the
// solve and is the same in every element there; it is also kept per node in
// `nodeValues`, which then covers a node no element uses, such as a
// coupling's reference point. A stress field is given per element:
// `nodeValues` is null, and the elements at a node may differ there.
export interface PlottedField {
  elementValues: Float64Array;
  offsets: Uint32Array;
  nodeValues: Float64Array | null;
}

/** Where each element's values start in a per-element-node array. */
export function elementOffsets(
  elements: readonly { nodeIds: readonly number[] }[],
): Uint32Array {
  const offsets = new Uint32Array(elements.length + 1);
  elements.forEach((element, e) => {
    offsets[e + 1] = offsets[e] + cornerCount(element);
  });
  return offsets;
}

// A node field read at every element's nodes.
function fromNodes(
  nodeValues: Float64Array,
  nodes: Node[],
  elements: Element[],
): PlottedField {
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const offsets = elementOffsets(elements);
  const elementValues = new Float64Array(offsets[elements.length]);
  elements.forEach((element, e) =>
    element.nodeIds.forEach((id, k) => {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(
          `element ${element.id} names node ${id}, which the mesh does not have`,
        );
      elementValues[offsets[e] + k] = nodeValues[i];
    }),
  );
  return { elementValues, offsets, nodeValues };
}

// Six tensor components per element node; throws when the count does not fit
// the mesh.
function checkedTensors(
  tensors: Float64Array,
  offsets: Uint32Array,
): Float64Array {
  const corners = offsets[offsets.length - 1];
  if (tensors.length !== 6 * corners)
    throw new Error(
      `the stress result carries ${tensors.length / 6} element corners for a mesh of ${corners} — the result is stale or belongs to a different mesh`,
    );
  return tensors;
}

/**
 * The von Mises stress at each element node, in model order, from that
 * node's own stress tensor, before any averaging (KOF-428): on a shell, the
 * worse of the top and bottom surfaces, as the solve's element von Mises is.
 * A result saved before stress tensors existed carries one von Mises value
 * per element only: each of the element's nodes then reads it. Null when the
 * result carries no von Mises stress.
 */
export function elementNodeVonMises(
  result: SolverResult,
  elements: Element[],
): Float64Array | null {
  const offsets = elementOffsets(elements);
  if (result.stress) {
    const top = tensorVonMises(checkedTensors(result.stress.top, offsets));
    if (result.stress.bottom === result.stress.top) return top;
    const bottom = tensorVonMises(
      checkedTensors(result.stress.bottom, offsets),
    );
    return top.map((value, at) => Math.max(value, bottom[at]));
  }
  const vm = result.vonMises;
  if (!vm) return null;
  if (vm.length !== elements.length)
    throw new Error(
      `von Mises result carries ${vm.length} values for ${elements.length} elements — the result is stale or belongs to a different mesh`,
    );
  const values = new Float64Array(offsets[elements.length]);
  elements.forEach((_, e) => values.fill(vm[e], offsets[e], offsets[e + 1]));
  return values;
}

// The stress component or principal stress on `surface` at each element
// node, from that node's tensor (KOF-447); null when the result carries no
// stress tensors.
function elementNodeStress(
  result: SolverResult,
  field: StressField,
  surface: ShellSurface,
  elements: Element[],
): Float64Array | null {
  if (!result.stress) return null;
  const offsets = elementOffsets(elements);
  const tensors = checkedTensors(result.stress[surface], offsets);
  const index = STRESS_FIELDS.indexOf(field);
  const which = field === "Max principal stress σ1" ? 0 : 2;
  return Float64Array.from({ length: tensors.length / 6 }, (_, at) =>
    index < 6
      ? tensors[6 * at + index]
      : principalStresses(tensors, 6 * at)[which],
  );
}

// The out-of-plane σzz or εzz of a 2D result at each triangle corner
// (KOF-522), or null when the result carries none: its one out-of-plane value
// is the field of its own idealisation.
function elementNodePlane(
  result: SolverResult,
  field: PlaneField,
  elements: Element[],
): Float64Array | null {
  const plane = result.plane;
  if (!plane || planeFieldOf(plane.idealisation) !== field) return null;
  const corners = elementOffsets(elements)[elements.length];
  if (plane.outOfPlane.length !== corners)
    throw new Error(
      `the out-of-plane result carries ${plane.outOfPlane.length} element corners for a mesh of ${corners} — the result is stale or belongs to a different mesh`,
    );
  return plane.outOfPlane;
}

/**
 * An element field given at each element node (model order) averaged at the
 * nodes as `averaging` asks (kofem_fem::element_nodal_field): the elements'
 * volumes weigh them, a shell facet's thickness being the one it was solved
 * with, and a body is the elements of one property.
 */
export function averagedField(
  values: Float64Array,
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  averaging: ResultAveraging,
): PlottedField {
  const offsets = elementOffsets(elements);
  if (values.length !== offsets[elements.length])
    throw new Error(
      `${values.length} element node values for a mesh of ${offsets[elements.length]} element nodes`,
    );
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  const order = packed.familyOrder;
  const averaged = elementNodalField(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    Uint32Array.from(order, (e) => elements[e].propertyId),
    toFamilyOrder(values, offsets, order),
    averaging.method,
    averaging.threshold,
    averaging.acrossBodies,
    triangleOrderOf(result),
  );
  return {
    elementValues: fromFamilyOrder(averaged, offsets, order),
    offsets,
    nodeValues: null,
  };
}

/**
 * The stress tensors of a result at each element node, `top` and, where a
 * shell's surfaces differ, `bottom`, each in family order
 * (kofem_fem::element_nodal_von_mises); null for a result saved without
 * tensors.
 */
export function familyTensors(
  result: SolverResult,
  elements: Element[],
  familyOrder: readonly number[],
): { top: Float64Array; bottom: Float64Array | undefined } | null {
  if (!result.stress) return null;
  const offsets = elementOffsets(elements);
  const tensorOffsets = offsets.map((offset) => 6 * offset);
  const ordered = (tensors: Float64Array) =>
    toFamilyOrder(checkedTensors(tensors, offsets), tensorOffsets, familyOrder);
  const { top, bottom } = result.stress;
  return {
    top: ordered(top),
    bottom: bottom === top ? undefined : ordered(bottom),
  };
}

// The von Mises stress as plotted from the stress tensors: patch recovery
// fits the components and takes the von Mises stress of the fitted tensor
// (KOF-555); the mean and the unaveraged plot average the von Mises values.
function vonMisesField(
  result: SolverResult,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  averaging: ResultAveraging,
): PlottedField {
  const offsets = elementOffsets(elements);
  const packed = packElements(
    nodes,
    elements,
    solvedProperties(result, properties),
  );
  const order = packed.familyOrder;
  const tensors = familyTensors(result, elements, order);
  if (!tensors) throw new Error("the result carries no stress tensors");
  const averaged = elementNodalVonMises(
    packed.points,
    packed.tets,
    packed.tetNodes,
    packed.hexes,
    packed.shells,
    packed.thicknesses,
    Uint32Array.from(order, (e) => elements[e].propertyId),
    tensors.top,
    tensors.bottom,
    averaging.method,
    averaging.threshold,
    averaging.acrossBodies,
    triangleOrderOf(result),
  );
  return {
    elementValues: fromFamilyOrder(averaged, offsets, order),
    offsets,
    nodeValues: null,
  };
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

/**
 * The plotted field (KOF-428): a displacement component or magnitude or a
 * contact field at the nodes, or a stress field at each element node averaged
 * as `averaging` asks. The result surface's colours, the legend's range, the
 * section cut, the probes, the statistics and the hand check all read it, so
 * they cannot disagree. Null when the result does not carry the field. The
 * Rust module must be loaded first (loadFemModule) for the stress fields.
 */
export function plottedField(
  result: SolverResult,
  resultType: ResultType,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  surface: ShellSurface,
  averaging: ResultAveraging,
): PlottedField | null {
  const field = buildField(
    result,
    resultType,
    nodes,
    elements,
    properties,
    surface,
    averaging,
  );
  if (field) refuseMissingValues(field, elements);
  return field;
}

// Only a node no element uses has no value (KOF-565): a NaN at an element's
// node is a broken result, refused where the field is built so that a reader
// skipping a NaN skips only such a node.
function refuseMissingValues(field: PlottedField, elements: Element[]): void {
  elements.forEach((element, e) => {
    // A beam's stress lies on its section, not on its axis nodes (KOF-552).
    if (field.nodeValues === null && element.type === "CBEAM") return;
    element.nodeIds.forEach((id, k) => {
      if (Number.isNaN(field.elementValues[field.offsets[e] + k]))
        throw new Error(
          `the plotted field has no value at node ${id}, which element ${element.id} uses — the result is broken`,
        );
    });
  });
}

function buildField(
  result: SolverResult,
  resultType: ResultType,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  surface: ShellSurface,
  averaging: ResultAveraging,
): PlottedField | null {
  const disp = result.displacements;
  if (disp.length !== nodes.length * 3)
    throw new Error(
      `displacement result carries ${disp.length} values for ${nodes.length} nodes (expected ${nodes.length * 3}) — the result is stale or belongs to a different mesh`,
    );
  if (isContactField(resultType)) {
    const values = nodeContactField(result, resultType, nodes);
    return values && fromNodes(values, nodes, elements);
  }
  if (resultType === "Von Mises stress" && result.stress) {
    if (elements.length === 0) return null;
    return vonMisesField(result, nodes, elements, properties, averaging);
  }
  const elementNodeValues =
    resultType === "Von Mises stress"
      ? elementNodeVonMises(result, elements)
      : isPlaneField(resultType)
        ? elementNodePlane(result, resultType, elements)
        : isStressField(resultType)
          ? elementNodeStress(result, resultType, surface, elements)
          : undefined;
  if (elementNodeValues === null) return null;
  if (elementNodeValues !== undefined) {
    if (elements.length === 0) return null;
    return averagedField(
      elementNodeValues,
      result,
      nodes,
      elements,
      properties,
      averaging,
    );
  }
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
  return fromNodes(values, nodes, elements);
}

/**
 * The plotted field's largest (`"max"`) or smallest (`"min"`) value at each
 * node, over the elements there: the value a node shows where the elements
 * leave a jump. A node field reads its own value. A node no element uses has
 * no value in an element field and reads NaN, which a caller skips.
 */
export function nodeExtremes(
  field: PlottedField,
  nodes: Node[],
  elements: Element[],
  which: "max" | "min",
): Float64Array {
  if (field.nodeValues) return field.nodeValues;
  const pick = which === "max" ? Math.max : Math.min;
  const values = new Float64Array(nodes.length).fill(NaN);
  const seen = new Uint8Array(nodes.length);
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  elements.forEach((element, e) =>
    element.nodeIds.forEach((id, k) => {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(
          `element ${element.id} names node ${id}, which the mesh does not have`,
        );
      const value = field.elementValues[field.offsets[e] + k];
      values[i] = seen[i] ? pick(values[i], value) : value;
      seen[i] = 1;
    }),
  );
  return values;
}

/**
 * The index of the node with the largest (`"max"`) or smallest (`"min"`)
 * value, the first one on a tie, skipping the nodes without a value (NaN, see
 * nodeExtremes).
 */
export function extremeNode(
  values: Float64Array,
  which: "max" | "min",
): number {
  let best = -1;
  values.forEach((value, i) => {
    if (Number.isNaN(value)) return;
    if (
      best < 0 ||
      (which === "max" ? value > values[best] : value < values[best])
    )
      best = i;
  });
  if (best < 0) throw new Error(tr(resultsMessages).noNodalValue);
  return best;
}

/** The plotted field in element `e` (model order) at its node `nodeId`. */
export function valueAtElementNode(
  field: PlottedField,
  e: number,
  element: Pick<Element, "id" | "nodeIds">,
  nodeId: number,
): number {
  const k = element.nodeIds.indexOf(nodeId);
  if (k < 0) throw new Error(`element ${element.id} has no node ${nodeId}`);
  return field.elementValues[field.offsets[e] + k];
}

/** The plotted field's min and max: over the nodes for a node field, over
 *  the element nodes otherwise. Null when it has no value anywhere. */
export function fieldRange(field: PlottedField): ResultRange | null {
  const values = field.nodeValues ?? field.elementValues;
  if (values.length === 0) return null;
  let min = Infinity,
    max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

// A contact field over the mesh nodes: the slave nodes' pressure or touching
// status, zero on every other node. A node with several conditions shows the
// largest value. Null for a result without contact.
function nodeContactField(
  result: SolverResult,
  field: ContactField,
  nodes: Node[],
): Float64Array | null {
  const contact = result.contact;
  if (!contact) return null;
  const indexOf = new Map(nodes.map((node, index) => [node.id, index]));
  const values = new Float64Array(nodes.length);
  const seen = new Uint8Array(nodes.length);
  contact.nodeIds.forEach((id, k) => {
    const index = indexOf.get(id);
    if (index === undefined)
      throw new Error(
        `contact result names node ${id}, which the mesh does not have — the result belongs to a different mesh`,
      );
    const value =
      field === "Contact pressure" ? contact.pressure[k] : contact.closed[k];
    values[index] = seen[index] ? Math.max(values[index], value) : value;
    seen[index] = 1;
  });
  return values;
}

/** Whether `resultType` is given per element (a stress), so the plot averages
 *  it at the nodes, rather than at the nodes by the solve. */
export function isElementField(resultType: ResultType): boolean {
  return (
    resultType === "Von Mises stress" ||
    isStressField(resultType) ||
    isPlaneField(resultType)
  );
}

// The normal stress along x, y and z.
const NORMAL_STRESSES = [
  "Normal stress σxx",
  "Normal stress σyy",
  "Normal stress σzz",
] as const satisfies readonly ResultType[];

// The fields a 2D result's plane holds at zero, for a plane whose normal lies
// along axis x, y or z: the translation along it, the two shears
// across it, and the normal stress along it, which is zero under plane stress
// and the out-of-plane σzz under plane strain. A tilted plane holds none of
// the global components at zero.
const ZERO_ACROSS: readonly (readonly ResultType[])[] = [
  ["Ux", NORMAL_STRESSES[0], "Shear stress τxy", "Shear stress τzx"],
  ["Uy", NORMAL_STRESSES[1], "Shear stress τxy", "Shear stress τyz"],
  ["Uz", NORMAL_STRESSES[2], "Shear stress τyz", "Shear stress τzx"],
];

// The fields a result offers: the contact fields only where it solved a
// contact, the out-of-plane field of a 2D result's own idealisation only, and
// on a 2D result none its plane (unit `planeNormal`) holds at zero.
export function resultTypesOf(
  result: Pick<SolverResult, "contact" | "plane"> | null,
  planeNormal: readonly number[] | null,
): ResultType[] {
  const plane = result?.plane ?? null;
  if (plane !== null && planeNormal === null)
    throw new Error("a 2D result's fields need its plane's normal");
  const axis =
    plane === null || planeNormal === null ? null : axisAcross(planeNormal);
  const zero: readonly ResultType[] = axis === null ? [] : ZERO_ACROSS[axis];
  return RESULT_TYPES.filter((type) =>
    isContactField(type)
      ? !!result?.contact
      : isPlaneField(type)
        ? plane !== null && planeFieldOf(plane.idealisation) === type
        : !zero.includes(type),
  );
}

// Whether the result has values of `resultType`: one of the fields it offers,
// and a stress only from a solve that returned stresses. A plot keeps its
// field through the next solve (ensurePlot), so it can hold one the result
// does not offer. Under plane strain that can be the normal stress across the
// plane: offered as the out-of-plane σzz, but solved and drawn all the same.
export function resultCarriesField(
  result: SolverResult,
  resultType: ResultType,
  planeNormal: readonly number[] | null,
): boolean {
  if (
    !resultTypesOf(result, planeNormal).includes(resultType) &&
    !isPlaneStrainNormal(result, resultType, planeNormal)
  )
    return false;
  if (resultType === "Von Mises stress") return !!result.vonMises;
  if (isStressField(resultType)) return !!result.stress;
  return true;
}

// Whether `resultType` is the normal stress across a plane strain result's
// plane, in the model's axes.
function isPlaneStrainNormal(
  result: SolverResult,
  resultType: ResultType,
  planeNormal: readonly number[] | null,
): boolean {
  if (result.plane?.idealisation !== "plane_strain" || planeNormal === null)
    return false;
  const axis = axisAcross(planeNormal);
  return axis !== null && resultType === NORMAL_STRESSES[axis];
}

export type ResultGroup = "displacement" | "stress" | "strain" | "contact";

const RESULT_GROUPS: readonly ResultGroup[] = [
  "displacement",
  "stress",
  "strain",
  "contact",
];

function resultGroupOf(resultType: ResultType): ResultGroup {
  if (isContactField(resultType)) return "contact";
  if (resultType === "Out-of-plane strain εzz") return "strain";
  return isElementField(resultType) ? "stress" : "displacement";
}

// The principal stresses are read beside von Mises; the tensor's own
// components, in the model's axes, are the detail behind them.
function isStressComponent(resultType: ResultType): boolean {
  return (
    resultType === "Out-of-plane stress σzz" ||
    (isStressField(resultType) && !resultType.includes("principal"))
  );
}

/** `fields` by kind, in the order of RESULT_GROUPS and each in its own order,
 *  without the kinds it has none of: the values a user reads first, and apart
 *  from them the components of the stress tensor. */
export function groupResultFields(
  fields: readonly ResultType[],
): { group: ResultGroup; fields: ResultType[]; components: ResultType[] }[] {
  return RESULT_GROUPS.map((group) => {
    const inGroup = fields.filter((field) => resultGroupOf(field) === group);
    return {
      group,
      fields: inGroup.filter((field) => !isStressComponent(field)),
      components: inGroup.filter(isStressComponent),
    };
  }).filter((entry) => entry.fields.length + entry.components.length > 0);
}

// Min/max of the plotted field. Returns null when the field cannot be
// computed (e.g. von Mises requested but unavailable).
export function computeResultRange(
  result: SolverResult,
  resultType: ResultType,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  surface: ShellSurface,
  averaging: ResultAveraging,
): ResultRange | null {
  if (nodes.length === 0) return null;
  const field = plottedField(
    result,
    resultType,
    nodes,
    elements,
    properties,
    surface,
    averaging,
  );
  return field && fieldRange(field);
}

const DISPLACEMENT_AXES: Partial<Record<ResultType, string>> = {
  Ux: "x",
  Uy: "y",
  Uz: "z",
};

// A field's symbol in plain text, for the legend: a lowercase u for
// displacement, as the Theory Guide's notation has it.
export function resultFieldSymbol(resultType: ResultType): string {
  // "Normal stress σxx" → "σxx", "Max principal stress σ1" → "σ1".
  if (isStressField(resultType) || isPlaneField(resultType))
    return resultType.split(" ").at(-1) as string;
  if (resultType === "Contact pressure") return "p_c";
  if (resultType === "Contact status") return "touching";
  if (resultType === "Von Mises stress") return "σ_vm";
  if (resultType === "Displacement (magnitude)") return "|u|";
  const axis = DISPLACEMENT_AXES[resultType];
  if (axis === undefined)
    throw new Error(`No symbol for the result field "${resultType}"`);
  return `u${axis}`;
}

/** A field's symbol as markup for lib/tex, or null for a field that has none
 *  (the contact status is a flag). */
export function resultFieldTex(resultType: ResultType): string | null {
  if (resultType === "Contact status") return null;
  if (resultType === "Contact pressure") return "$p_{\\u{c}}$";
  if (resultType === "Von Mises stress") return "$σ_{\\u{vm}}$";
  if (resultType === "Displacement (magnitude)") return "$|u|$";
  // "σxx" → σ with the index xx, "ux" → u with the index x.
  const [letter, ...index] = resultFieldSymbol(resultType);
  return index.length === 1
    ? `$${letter}_${index[0]}$`
    : `$${letter}_{${index.join("")}}$`;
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
