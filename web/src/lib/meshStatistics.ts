// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Mesh step lists per body (KOF-497), around the Rust computation
// (crates/kofem-fem/src/mesh_statistics.rs, called as meshBodyStatistics).
// The Rust module must be loaded first (loadFemModule).

import { triangleThickness } from "./planeModel";
import {
  meshBodyStatistics as rustBodyStatistics,
  meshMeanEdgeLength as rustMeanEdgeLength,
  meshNodeCount as rustNodeCount,
} from "../wasm/fem/kofem_wasm.js";
import type { Element, Node, Property } from "../store/modelStore";
import type { Material } from "../store/materialSlice";
import { tr } from "../i18n/useLocale";
import { meshMessages } from "../i18n/messages/mesh";

export interface BodyMeshStatistics {
  // The CAD solid (body or region) id, as in the model tree.
  body: number;
  // Mean length of the body's distinct element edges (mm).
  meanEdgeLength: number;
  // mm³.
  volume: number;
  // Tonnes (the app's N·mm·t system); null when the body has no density.
  mass: number | null;
}

// The CAD solid an element's property stands for: a derived shell section
// counts for the body whose walls it replaces.
function solidOf(property: Property): number {
  return property.sourceBodyId ?? property.id;
}

// The density a body's mass is taken from, or none: a material nobody chose
// (materialUnconfirmed) or one that no longer exists gives no density, never
// a default one. The material store keeps 0 for a density not set.
function densityOf(
  property: Property,
  materials: readonly Material[],
): number | undefined {
  if (property.materialUnconfirmed) return undefined;
  const density = materials.find((m) => m.id === property.materialId)?.density;
  return density === undefined || density === 0 ? undefined : density;
}

// The mesh stores corners only; the solver adds the quadratic nodes.
const CORNERS = {
  CTETRA: 4,
  CHEXA: 8,
  CTRIA3: 3,
  CPLANE3: 3,
  CBEAM: 2,
} as const;

/**
 * The mean element edge length, volume and mass of every body with elements,
 * in body id order.
 */
export function meshBodyStatistics(
  nodes: readonly Node[],
  elements: readonly Element[],
  properties: readonly Property[],
  materials: readonly Material[],
): BodyMeshStatistics[] {
  const text = tr(meshMessages);
  const index = new Map<number, number>();
  const points = new Float64Array(nodes.length * 3);
  nodes.forEach((node, i) => {
    index.set(node.id, i);
    points[3 * i] = node.x;
    points[3 * i + 1] = node.y;
    points[3 * i + 2] = node.z;
  });
  const propertyById = new Map(properties.map((p) => [p.id, p]));
  const tets: number[] = [];
  const tetBodies: number[] = [];
  const hexes: number[] = [];
  const hexBodies: number[] = [];
  const facets: number[] = [];
  const facetBodies: number[] = [];
  const thicknesses: number[] = [];
  for (const element of elements) {
    const property = propertyById.get(element.propertyId);
    if (property === undefined)
      throw new Error(
        text.statisticsUnknownProperty(element.id, element.propertyId),
      );
    const corners = CORNERS[element.type];
    if (element.nodeIds.length !== corners)
      throw new Error(
        text.statisticsNodeCount(
          element.id,
          element.type,
          element.nodeIds.length,
          corners,
        ),
      );
    const at = element.nodeIds.map((id) => {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(text.statisticsUnknownNode(element.id, id));
      return i;
    });
    // A beam body is listed by its elements and section (MeshPanel), not by
    // the volume statistics of its elements.
    if (element.type === "CBEAM") continue;
    const body = solidOf(property);
    if (element.type === "CTETRA") {
      tets.push(...at);
      tetBodies.push(body);
    } else if (element.type === "CHEXA") {
      hexes.push(...at);
      hexBodies.push(body);
    } else {
      const thickness = triangleThickness(element.type, property);
      if (thickness === undefined)
        throw new Error(text.statisticsNoThickness(element.id));
      facets.push(...at);
      facetBodies.push(body);
      thicknesses.push(thickness);
    }
  }
  const densityBodies: number[] = [];
  const densities: number[] = [];
  for (const property of properties) {
    if (property.sourceBodyId !== undefined) continue;
    const density = densityOf(property, materials);
    if (density === undefined) continue;
    densityBodies.push(property.id);
    densities.push(density);
  }
  const stats = rustBodyStatistics(
    points,
    Uint32Array.from(tets),
    CORNERS.CTETRA,
    Uint32Array.from(hexes),
    CORNERS.CHEXA,
    Uint32Array.from(facets),
    Float64Array.from(thicknesses),
    Uint32Array.from([...tetBodies, ...hexBodies, ...facetBodies]),
    Uint32Array.from(densityBodies),
    Float64Array.from(densities),
  );
  try {
    return Array.from({ length: stats.count }, (_, i) => ({
      body: stats.body(i),
      meanEdgeLength: stats.meanEdgeLength(i),
      volume: stats.volume(i),
      mass: stats.mass(i) ?? null,
    }));
  } finally {
    stats.free();
  }
}

/**
 * The mean length of the whole mesh's distinct element edges (mm), an edge
 * that bodies share counted once: the size the refinement study measures
 * each level by (KOF-564).
 */
export function meshMeanEdgeLength(
  nodes: readonly Node[],
  elements: readonly Element[],
): number {
  const text = tr(meshMessages);
  const index = new Map<number, number>();
  const points = new Float64Array(nodes.length * 3);
  nodes.forEach((node, i) => {
    index.set(node.id, i);
    points[3 * i] = node.x;
    points[3 * i + 1] = node.y;
    points[3 * i + 2] = node.z;
  });
  const corners = {
    tets: [] as number[],
    hexes: [] as number[],
    facets: [] as number[],
  };
  for (const element of elements) {
    // A beam element is the axis of a section, not a mesh cell to size.
    if (element.type === "CBEAM") continue;
    const at = element.nodeIds.map((id) => {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(text.statisticsUnknownNode(element.id, id));
      return i;
    });
    const list =
      element.type === "CTETRA"
        ? corners.tets
        : element.type === "CHEXA"
          ? corners.hexes
          : corners.facets;
    list.push(...at);
  }
  return rustMeanEdgeLength(
    points,
    Uint32Array.from(corners.tets),
    CORNERS.CTETRA,
    Uint32Array.from(corners.hexes),
    CORNERS.CHEXA,
    Uint32Array.from(corners.facets),
  );
}

/**
 * Every node the solve has unknowns at (KOF-634): the corners, and on a
 * quadratic mesh the edge, face and centre nodes the solve adds — the count
 * the example pages state. Tetrahedra, hexahedra and 2D triangles take the
 * order; shell facets and beams stay linear. Around kofem_fem's
 * mesh_node_count (crates/kofem-fem/src/mesh_statistics.rs).
 */
export function meshNodeCount(
  nodes: readonly Node[],
  elements: readonly Element[],
  order: number,
): number {
  const text = tr(meshMessages);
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
  const triangles: number[] = [];
  for (const element of elements) {
    const target =
      element.type === "CTETRA"
        ? tets
        : element.type === "CHEXA"
          ? hexes
          : element.type === "CPLANE3"
            ? triangles
            : null;
    if (target === null) continue;
    const corners = CORNERS[element.type];
    if (element.nodeIds.length !== corners)
      throw new Error(
        text.statisticsNodeCount(
          element.id,
          element.type,
          element.nodeIds.length,
          corners,
        ),
      );
    for (const id of element.nodeIds) {
      const i = index.get(id);
      if (i === undefined)
        throw new Error(text.statisticsUnknownNode(element.id, id));
      target.push(i);
    }
  }
  return rustNodeCount(
    points,
    Uint32Array.from(tets),
    Uint32Array.from(hexes),
    Uint32Array.from(triangles),
    order,
  );
}
