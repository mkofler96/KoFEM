// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// Mapping between an idealised shell mid-surface and the original store mesh:
// nearest-node lookup and the per-element von Mises recovery the auto-shell
// paths (coupled and pure shell) share.

import { nearestShellNodes } from "../../wasm/fem/kofem_wasm.js";
import type { Element, Node } from "../../workers/solverTypes.js";

// The mid-surface node, by index into the shell's own vertices, that each
// mapped store node and each mapped element's centroid lies nearest.
export interface ShellNodeMap {
  ofNode(nodeId: number): number;
  ofElement(element: Element): number;
}

// The mean position of an element's nodes. Throws for a node the model does
// not have; `context` names the path in the error.
function centroid(
  element: Element,
  nodeById: Map<number, Node>,
  context: string,
): [number, number, number] {
  let cx = 0,
    cy = 0,
    cz = 0;
  for (const nid of element.nodeIds) {
    const nd = nodeById.get(nid);
    if (!nd)
      throw new Error(
        `${context}: element ${element.id} references unknown node id ${nid}`,
      );
    cx += nd.x;
    cy += nd.y;
    cz += nd.z;
  }
  const k = element.nodeIds.length;
  return [cx / k, cy / k, cz / k];
}

// Map `nodes` and the centroids of `elements` onto the shell mid-surface
// (`vertices` x, y, z per node, `triangles` three node indices per facet) in
// one call into the Rust locator (crates/kofem-shellize/src/locator.rs),
// which finds the truly nearest node (KOF-636). Asking the map for a node or
// element that was not mapped throws. The Rust module must be loaded first
// (loadFemModule).
export function mapToShellNodes(
  shell: { vertices: ArrayLike<number>; triangles: ArrayLike<number> },
  nodes: Node[],
  elements: Element[],
  nodeById: Map<number, Node>,
): ShellNodeMap {
  const queries = new Float64Array(3 * (nodes.length + elements.length));
  nodes.forEach((node, i) => queries.set([node.x, node.y, node.z], 3 * i));
  elements.forEach((element, i) =>
    queries.set(
      centroid(element, nodeById, "shell mapping"),
      3 * (nodes.length + i),
    ),
  );
  const nearest = nearestShellNodes(
    Float64Array.from(shell.vertices),
    Uint32Array.from(shell.triangles),
    queries,
  );
  const byNode = new Map(nodes.map((node, i) => [node.id, nearest[i]]));
  const byElement = new Map(
    elements.map((element, i) => [element.id, nearest[nodes.length + i]]),
  );
  return {
    ofNode: (nodeId) => {
      const index = byNode.get(nodeId);
      if (index === undefined)
        throw new Error(
          `shell mapping: node ${nodeId} was not mapped onto the mid-surface`,
        );
      return index;
    },
    ofElement: (element) => {
      const index = byElement.get(element.id);
      if (index === undefined)
        throw new Error(
          `shell mapping: element ${element.id} was not mapped onto the mid-surface`,
        );
      return index;
    },
  };
}

// Per shell node, the worst surface stress of its adjacent facets. `triangles`
// is flat (3 node indices per facet), `facetVm` one value per facet.
export function maxFacetStressPerNode(
  triangles: ArrayLike<number>,
  facetVm: ArrayLike<number>,
): Map<number, number> {
  const vmByNode = new Map<number, number>();
  for (let t = 0; t < triangles.length / 3; t++) {
    const vm = facetVm[t];
    for (const node of [
      triangles[3 * t],
      triangles[3 * t + 1],
      triangles[3 * t + 2],
    ])
      vmByNode.set(node, Math.max(vmByNode.get(node) ?? 0, vm));
  }
  return vmByNode;
}

// The recovered stress of an original element: the worst adjacent-facet stress
// at `shellNode`, the mid-surface node nearest its centroid. Throws when that
// node touches no facet; `context` names the path in the error.
export function shellStressAtCentroid(
  element: Element,
  shellNode: number,
  vmByShellNode: Map<number, number>,
  context: string,
): number {
  const vm = vmByShellNode.get(shellNode);
  if (vm === undefined)
    throw new Error(
      `${context}: element ${element.id} lies nearest mid-surface node ${shellNode}, which no shell facet uses`,
    );
  return vm;
}

// Per shell node, the mean stress tensor (six components) of the facets
// around it, each facet's tensor at its corner on that node (the solve gives
// three corner tensors per facet). A component cannot take the "worst" facet as
// von Mises does, so the facets are averaged, as the result plot averages them
// at a node.
export function meanFacetTensorPerNode(
  triangles: ArrayLike<number>,
  cornerTensors: Float64Array,
): Map<number, Float64Array> {
  if (cornerTensors.length !== 6 * triangles.length)
    throw new Error(
      `stress mapping: ${cornerTensors.length / 6} facet corner tensors for ${triangles.length / 3} facets`,
    );
  const sums = new Map<number, { sum: Float64Array; count: number }>();
  for (let c = 0; c < triangles.length; c++) {
    const node = triangles[c];
    let entry = sums.get(node);
    if (!entry) {
      entry = { sum: new Float64Array(6), count: 0 };
      sums.set(node, entry);
    }
    for (let k = 0; k < 6; k++) entry.sum[k] += cornerTensors[6 * c + k];
    entry.count++;
  }
  const means = new Map<number, Float64Array>();
  for (const [node, { sum, count }] of sums)
    means.set(
      node,
      sum.map((v) => v / count),
    );
  return means;
}

// The recovered corner tensors of an original element: at each of its nodes,
// the mean tensor of the shell node `shellNodeOf` gives for it, the one
// nearest that node. Throws when that node touches no facet.
export function shellTensorsAtCorners(
  element: Element,
  shellNodeOf: (nodeId: number) => number,
  tensorByShellNode: Map<number, Float64Array>,
  context: string,
): Float64Array {
  const out = new Float64Array(6 * element.nodeIds.length);
  element.nodeIds.forEach((nid, corner) => {
    const pi = shellNodeOf(nid);
    const tensor = tensorByShellNode.get(pi);
    if (!tensor)
      throw new Error(
        `${context}: node ${nid} lies nearest mid-surface node ${pi}, which no shell facet uses`,
      );
    out.set(tensor, 6 * corner);
  });
  return out;
}
