// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Volume-weighted percentiles of the plotted nodal field (KOF-477), around the
// Rust computation (crates/kofem-fem/src/field_statistics.rs, called as
// nodalPercentiles). The Rust module must be loaded first (loadFemModule).

import { triangleThickness } from "./planeModel";
import {
  fieldPeak,
  nodalPercentiles,
  PeakConditions,
} from "../wasm/fem/kofem_wasm.js";
import type { Element, Node, Property } from "../store/modelStore";
import { cornerCount, type ElementStress } from "./stressFields";
import type { PickGeometry } from "./facePick";
import { tr } from "../i18n/useLocale";
import { resultsMessages } from "../i18n/messages/results";

/** The share of the model's volume each percentile row in Results stands for. */
export const RESULT_PERCENTILES = [0.95, 0.99] as const;

// The app's nodes and elements as the Rust module's statistics take them:
// coordinates in node order, connectivities by node index per element family,
// and where each element lands in the family order (tetrahedra, hexahedra,
// shell facets), which per-element inputs follow.
export interface PackedElements {
  points: Float64Array;
  tets: Uint32Array;
  tetNodes: number;
  hexes: Uint32Array;
  shells: Uint32Array;
  thicknesses: Float64Array;
  familyOrder: number[];
}

export function packElements(
  nodes: Node[],
  elements: Element[],
  properties: Property[],
): PackedElements {
  const text = tr(resultsMessages);
  const index = new Map<number, number>();
  const points = new Float64Array(nodes.length * 3);
  nodes.forEach((node, i) => {
    index.set(node.id, i);
    points[3 * i] = node.x;
    points[3 * i + 1] = node.y;
    points[3 * i + 2] = node.z;
  });
  const tets: number[] = [];
  const hexes: number[] = [];
  const shells: number[] = [];
  const thicknesses: number[] = [];
  const tetOrder: number[] = [];
  const hexOrder: number[] = [];
  const shellOrder: number[] = [];
  let tetNodes = 4;
  elements.forEach((element, e) => {
    const at = element.nodeIds.map((id) => {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(text.percentileUnknownNode(element.id, id));
      return i;
    });
    if (element.type === "CTETRA") {
      tetNodes = at.length;
      tets.push(...at);
      tetOrder.push(e);
    } else if (element.type === "CHEXA") {
      hexes.push(...at);
      hexOrder.push(e);
    } else {
      const thickness = triangleThickness(
        element.type,
        properties.find((p) => p.id === element.propertyId),
      );
      if (thickness === undefined)
        throw new Error(text.percentileNoThickness(element.id));
      shells.push(...at);
      thicknesses.push(thickness);
      shellOrder.push(e);
    }
  });
  return {
    points,
    tets: Uint32Array.from(tets),
    tetNodes,
    hexes: Uint32Array.from(hexes),
    shells: Uint32Array.from(shells),
    thicknesses: Float64Array.from(thicknesses),
    familyOrder: [...tetOrder, ...hexOrder, ...shellOrder],
  };
}

/**
 * A result's stress tensors as the Rust module recovers von Mises from them
 * (nodalVonMises): six values per element corner, the elements in family
 * order, one surface after another. A model without shells holds the same
 * tensors on every surface and passes them once; one with shells passes its
 * top and bottom, the two a facet's von Mises stress is the worse of.
 */
export function packStressTensors(
  stress: ElementStress,
  elements: Element[],
  familyOrder: readonly number[],
): { tensors: Float64Array; surfaces: number } {
  const offsets: number[] = [];
  let corners = 0;
  for (const element of elements) {
    offsets.push(6 * corners);
    corners += cornerCount(element);
  }
  const surfaces =
    stress.top === stress.bottom ? [stress.top] : [stress.top, stress.bottom];
  for (const tensors of surfaces)
    if (tensors.length !== 6 * corners)
      throw new Error(
        `the stress result carries ${tensors.length / 6} element corners for a mesh of ${corners} — the result is stale or belongs to a different mesh`,
      );
  const packed = new Float64Array(6 * corners * surfaces.length);
  let at = 0;
  for (const tensors of surfaces)
    for (const e of familyOrder) {
      const length = 6 * cornerCount(elements[e]);
      packed.set(tensors.subarray(offsets[e], offsets[e] + length), at);
      at += length;
    }
  return { tensors: packed, surfaces: surfaces.length };
}

/**
 * The volume-weighted `quantiles` of `values` (one per node, in node order):
 * for each, the lowest value with that share of the volume at or below it.
 * A shell facet's volume is its area times its property's thickness.
 */
export function fieldPercentiles(
  values: Float64Array,
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  quantiles: readonly number[],
): number[] {
  const packed = packElements(nodes, elements, properties);
  return Array.from(
    nodalPercentiles(
      packed.points,
      values,
      packed.tets,
      packed.tetNodes,
      packed.hexes,
      packed.shells,
      packed.thicknesses,
      Float64Array.from(quantiles),
    ),
  );
}

interface PeakSelection {
  nodeIds: readonly number[];
  geometry?: PickGeometry;
}

/** A support, as fieldPeakLocation reads it. */
export interface PeakSupport {
  name: string;
  dofs: readonly number[];
  faces: readonly PeakSelection[];
}

/** A load, as fieldPeakLocation reads it. */
export interface PeakLoad {
  name: string;
  faces: readonly PeakSelection[];
}

/** A coupling, as fieldPeakLocation reads it. */
export interface PeakCoupling {
  name: string;
  refNodeId: number;
  faces: readonly PeakSelection[];
}

export interface PeakLocation {
  nodeId: number;
  // The node, undeformed (mm).
  at: [number, number, number];
  value: number;
  // The idealised supports and loads on the node or beside it, within its
  // elements, supports first.
  on: { kind: "support" | "load"; name: string }[];
}

/**
 * Where `values` (one per node, in node order) is largest, and the idealised
 * supports and loads on that node or on a node it shares an element with
 * (KOF-495). Rust decides which groups are idealised
 * (crates/kofem-fem/src/field_peak.rs, called as fieldPeak); this
 * maps node ids to indices and hands it the groups as they are.
 */
export function fieldPeakLocation(
  values: Float64Array,
  nodes: readonly Node[],
  elements: readonly Pick<Element, "id" | "type" | "nodeIds">[],
  supports: readonly PeakSupport[],
  loads: readonly PeakLoad[],
  couplings: readonly PeakCoupling[],
): PeakLocation {
  const text = tr(resultsMessages);
  const index = new Map<number, number>();
  const points = new Float64Array(nodes.length * 3);
  nodes.forEach((node, i) => {
    index.set(node.id, i);
    points[3 * i] = node.x;
    points[3 * i + 1] = node.y;
    points[3 * i + 2] = node.z;
  });
  const indices = (owner: string, ids: readonly number[]) =>
    Uint32Array.from(ids, (id) => {
      const i = index.get(id);
      if (i === undefined) throw new Error(text.peakUnknownNode(owner, id));
      return i;
    });
  const shellTriangles = elements.flatMap((element) =>
    element.type === "CTRIA3"
      ? Array.from(indices(text.peakElement(element.id), element.nodeIds))
      : [],
  );
  const groups = [
    ...supports.map((group) => ({ kind: "support" as const, group })),
    ...loads.map((group) => ({ kind: "load" as const, group })),
  ];
  const conditions = new PeakConditions();
  try {
    for (const { kind, group } of groups) {
      if (kind === "support") conditions.support(Uint32Array.from(group.dofs));
      else conditions.load();
      for (const face of group.faces)
        conditions.select(face.geometry, indices(group.name, face.nodeIds));
    }
    for (const coupling of couplings) {
      const [reference] = indices(coupling.name, [coupling.refNodeId]);
      conditions.coupling(
        reference,
        indices(
          coupling.name,
          coupling.faces.flatMap((face) => face.nodeIds),
        ),
      );
    }
    const elementNodes: number[] = [];
    const elementOffsets = [0];
    for (const element of elements) {
      elementNodes.push(
        ...indices(text.peakElement(element.id), element.nodeIds),
      );
      elementOffsets.push(elementNodes.length);
    }
    const peak = fieldPeak(
      points,
      values,
      Uint32Array.from(shellTriangles),
      Uint32Array.from(elementNodes),
      Uint32Array.from(elementOffsets),
      conditions,
    );
    try {
      const [x, y, z] = peak.at;
      return {
        nodeId: nodes[peak.node].id,
        at: [x, y, z],
        value: peak.value,
        on: Array.from(peak.idealised, (k) => ({
          kind: groups[k].kind,
          name: groups[k].group.name,
        })),
      };
    } finally {
      peak.free();
    }
  } finally {
    conditions.free();
  }
}
