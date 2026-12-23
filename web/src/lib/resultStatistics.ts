// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Volume-weighted percentiles of the plotted field (KOF-477), around the Rust
// computation (crates/kofem-fem/src/field_statistics.rs, called as
// nodalPercentiles for a node field and elementNodePercentiles for a field at
// each element node). The Rust module must be loaded first (loadFemModule).

import { triangleThickness } from "./planeModel";
import {
  elementNodePercentiles,
  fieldPeak,
  nodalPercentiles,
  PeakConditions,
} from "../wasm/fem/kofem_wasm.js";
import type { Element, Node, Property } from "../store/modelStore";
import type { PickGeometry } from "./facePick";
import { intlTag, tr } from "../i18n/useLocale";
import { formatExponential } from "../i18n/numbers";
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
    // A beam's stress lies on its section, not on a volume of its own: it
    // takes no share of the solid's volume (KOF-552).
    if (element.type === "CBEAM") return;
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
 * Values given at each element node in model order (element e's from
 * `offsets[e]` to `offsets[e + 1]`), reordered into `familyOrder`, the order
 * the Rust module takes elements in. An element the family order leaves out
 * (a beam, KOF-552) is left out here too.
 */
export function toFamilyOrder(
  values: Float64Array,
  offsets: Uint32Array,
  familyOrder: readonly number[],
): Float64Array {
  const total = offsets[offsets.length - 1];
  if (values.length !== total)
    throw new Error(
      `${values.length} element node values, but the elements have ${total} nodes`,
    );
  const count = familyOrder.reduce(
    (n, e) => n + offsets[e + 1] - offsets[e],
    0,
  );
  const out = new Float64Array(count);
  let at = 0;
  for (const e of familyOrder) {
    out.set(values.subarray(offsets[e], offsets[e + 1]), at);
    at += offsets[e + 1] - offsets[e];
  }
  return out;
}

/**
 * The inverse of toFamilyOrder: values in `familyOrder` back in model order.
 * An element the family order leaves out has no value (NaN).
 */
export function fromFamilyOrder(
  values: Float64Array,
  offsets: Uint32Array,
  familyOrder: readonly number[],
): Float64Array {
  const out = new Float64Array(offsets[offsets.length - 1]).fill(Number.NaN);
  let at = 0;
  for (const e of familyOrder) {
    const count = offsets[e + 1] - offsets[e];
    out.set(values.subarray(at, at + count), offsets[e]);
    at += count;
  }
  if (at !== values.length)
    throw new Error(
      `${values.length} values in family order, but its elements have ${at} nodes`,
    );
  return out;
}

/**
 * The volume-weighted `quantiles` of the plotted field: for each, the lowest
 * value with that share of the volume at or below it. A node field weighs
 * each node by its share of the volume of the elements at it; a field at each
 * element node weighs each element node by its element's volume over its node
 * count. A shell facet's volume is its area times its property's thickness.
 */
export function fieldPercentiles(
  field: {
    elementValues: Float64Array;
    offsets: Uint32Array;
    nodeValues: Float64Array | null;
  },
  nodes: Node[],
  elements: Element[],
  properties: Property[],
  quantiles: readonly number[],
): number[] {
  const packed = packElements(nodes, elements, properties);
  const asked = Float64Array.from(quantiles);
  return Array.from(
    field.nodeValues
      ? nodalPercentiles(
          packed.points,
          field.nodeValues,
          packed.tets,
          packed.tetNodes,
          packed.hexes,
          packed.shells,
          packed.thicknesses,
          asked,
        )
      : elementNodePercentiles(
          packed.points,
          packed.tets,
          packed.tetNodes,
          packed.hexes,
          packed.shells,
          packed.thicknesses,
          toFamilyOrder(field.elementValues, field.offsets, packed.familyOrder),
          asked,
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
 * The note beside a peak on idealised supports or loads (KOF-495): where it
 * is, and the volume-weighted P99 (in `unit`) to judge the part on instead.
 * The Results panel and the report both word it here (KOF-632).
 */
export function peakOnBoundaryNote(
  on: PeakLocation["on"],
  p99: number | undefined,
  unit: string,
): string {
  const text = tr(resultsMessages);
  const intl = intlTag();
  return text.peakOnBoundary(
    new Intl.ListFormat(intl).format(
      on.map(({ kind, name }) =>
        kind === "support" ? text.peakSupport(name) : text.peakLoad(name),
      ),
    ),
    p99 === undefined
      ? undefined
      : `${formatExponential(p99, 3, intl)} ${unit}`,
  );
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
  const trianglesOf = (type: Element["type"]) =>
    Uint32Array.from(
      elements.flatMap((element) =>
        element.type === type
          ? Array.from(indices(text.peakElement(element.id), element.nodeIds))
          : [],
      ),
    );
  // A shell's edge and a 2D model's edge bound the part.
  const shellTriangles = trianglesOf("CTRIA3");
  const planeTriangles = trianglesOf("CPLANE3");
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
      // A beam's stress lies on its section, not on its axis nodes (KOF-552).
      if (element.type === "CBEAM") continue;
      elementNodes.push(
        ...indices(text.peakElement(element.id), element.nodeIds),
      );
      elementOffsets.push(elementNodes.length);
    }
    const peak = fieldPeak(
      points,
      values,
      shellTriangles,
      planeTriangles,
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
