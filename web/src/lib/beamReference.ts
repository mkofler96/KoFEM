// SPDX-FileCopyrightText: 2026 Michael Kofler
// SPDX-License-Identifier: AGPL-3.0-or-later

// A coupling's reference point on a beam's axis is a node of that beam
// (KOF-658): a bolt modelled as a beam, passing through a bore or an open
// slot, is tied to the surface it bears on at the bolt's own node there. The
// geometry, and the split of the beam's elements to pass through the point,
// are the Rust module's (kofem_fem::beam::axis_node); this file maps them to
// the store's node and element ids. When the coupling moves or goes, a plain
// beam node takes its place.

import type { Element, Node } from "../store/geometrySlice.js";
import { BEAM_AXIS_TOLERANCE, type BeamBody } from "./beamBodies.js";
import {
  beamAxisStation,
  beamNearestAxisPoint,
  threadBeamNode as threadInRust,
} from "../wasm/fem/kofem_wasm.js";

type Vec3 = [number, number, number];

interface Mesh {
  nodes: Node[];
  elements: Element[];
}

export type BeamProperty = {
  id: number;
  beamBody?: BeamBody;
  suppressed?: boolean;
};

function beams(
  properties: readonly BeamProperty[],
): { id: number; beam: BeamBody }[] {
  return properties.flatMap(({ id, beamBody, suppressed }) =>
    beamBody === undefined || suppressed ? [] : [{ id, beam: beamBody }],
  );
}

// How far along `beam`'s axis `point` lies, when it lies on the axis strictly
// between the ends; undefined otherwise. A point at a beam's end is the end's
// joint to its face, made by the solve itself, not a point inside the beam.
function stationOn(beam: BeamBody, point: Vec3): number | undefined {
  return beamAxisStation(
    Float64Array.from(beam.start),
    Float64Array.from(beam.end),
    Float64Array.from(point),
    BEAM_AXIS_TOLERANCE,
  );
}

// The beam body whose axis passes through `point` strictly between its ends,
// or null.
export function beamOnAxis(
  point: Vec3,
  properties: readonly BeamProperty[],
): number | null {
  const found = beams(properties).find(
    ({ beam }) => stationOn(beam, point) !== undefined,
  );
  return found === undefined ? null : found.id;
}

// The points of beams' axes a coupling's reference point may sit on, for a
// surface whose centroid is `centroid` and whose extent is `reach`: the axis
// point nearest the centroid, of each beam that passes within the surface's
// own extent of it, strictly between the beam's ends.
export function beamAxisOptions(
  centroid: Vec3,
  reach: number,
  properties: readonly BeamProperty[],
): { body: number; point: Vec3 }[] {
  return beams(properties).flatMap(({ id, beam }) => {
    const foot = beamNearestAxisPoint(
      Float64Array.from(beam.start),
      Float64Array.from(beam.end),
      Float64Array.from(centroid),
      reach,
      BEAM_AXIS_TOLERANCE,
    );
    return foot === undefined
      ? []
      : [{ body: id, point: [foot[0], foot[1], foot[2]] as Vec3 }];
  });
}

// The coupling, other than the one whose node is `except`, whose reference
// point lies at the same point of the same beam as `point`: two couplings
// cannot share one beam node. Its name, or null.
export function sharedBeamPoint(
  point: Vec3,
  except: number | null,
  couplings: readonly { refNodeId: number; name: string; point: Vec3 }[],
  properties: readonly BeamProperty[],
): string | null {
  const on = beams(properties)
    .map(({ beam }) => ({ beam, here: stationOn(beam, point) }))
    .find(({ here }) => here !== undefined);
  if (on === undefined) return null;
  const { beam, here } = on as { beam: BeamBody; here: number };
  const other = couplings.find((coupling) => {
    if (coupling.refNodeId === except) return false;
    const there = stationOn(beam, coupling.point);
    return (
      there !== undefined &&
      Math.abs(there - here) <= BEAM_AXIS_TOLERANCE * beam.length
    );
  });
  return other === undefined ? null : other.name;
}

// Make node `nodeId` (in `model.nodes`, on body `body`'s axis strictly between
// its ends) a node of that beam. `anchors` are the other couplings' nodes on
// the beam: they stay where they are. New nodes are numbered from
// `firstNodeId`, new elements after the model's highest.
export function threadBeamNode(
  model: Mesh,
  body: number,
  nodeId: number,
  anchors: ReadonlySet<number>,
  firstNodeId: number,
): Mesh {
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  const beamElements = model.elements.filter(
    (element) => element.type === "CBEAM" && element.propertyId === body,
  );
  const ids = [...new Set(beamElements.flatMap((element) => element.nodeIds))];
  const local = new Map(ids.map((id, index) => [id, index]));
  const positions = ids.flatMap((id) => {
    const node = byId.get(id);
    if (node === undefined)
      throw new Error(
        `node ${id} of beam body ${body} is not in the mesh — the mesh is inconsistent`,
      );
    return [node.x, node.y, node.z];
  });
  const point = byId.get(nodeId);
  if (point === undefined)
    throw new Error(`reference node ${nodeId} is not in the mesh`);
  const threaded = threadInRust(
    Float64Array.from(positions),
    Uint32Array.from(
      beamElements.flatMap((element) =>
        element.nodeIds.map((id) => local.get(id) as number),
      ),
    ),
    Float64Array.from([point.x, point.y, point.z]),
    Uint32Array.from(
      ids.flatMap((id, index) => (anchors.has(id) ? [index] : [])),
    ),
    BEAM_AXIS_TOLERANCE,
  );

  // Rust numbers the beam's nodes as given, then the reference point, then
  // the added nodes.
  const added = threaded.newNodes;
  const idOf = (index: number): number =>
    index < ids.length
      ? ids[index]
      : index === ids.length
        ? nodeId
        : firstNodeId + index - ids.length - 1;
  const newNodes: Node[] = [];
  for (let k = 0; k < added.length; k += 3)
    newNodes.push({
      id: firstNodeId + k / 3,
      x: added[k],
      y: added[k + 1],
      z: added[k + 2],
    });
  const removedNodes = new Set([...threaded.removedNodes].map(idOf));
  const removedElements = new Set(
    [...threaded.removedElements].map((index) => beamElements[index]),
  );
  let nextElementId =
    model.elements.reduce(
      (highest, element) => Math.max(highest, element.id),
      -1,
    ) + 1;
  const connectivity = threaded.newElements;
  const newElements: Element[] = [];
  for (let k = 0; k < connectivity.length; k += 2)
    newElements.push({
      id: nextElementId++,
      type: "CBEAM",
      nodeIds: [idOf(connectivity[k]), idOf(connectivity[k + 1])],
      propertyId: body,
    });
  threaded.free();
  return {
    nodes: [
      ...model.nodes.filter((node) => !removedNodes.has(node.id)),
      ...newNodes,
    ],
    elements: [
      ...model.elements.filter((element) => !removedElements.has(element)),
      ...newElements,
    ],
  };
}

// Hand a coupling's node `nodeId` back from the beams it belongs to: a plain
// node `newId` at the same point takes its place in their elements, and the
// coupling's node stays for the coupling to move or delete. A node no beam
// uses is no business of this.
export function releaseBeamNode(
  model: Mesh,
  nodeId: number,
  newId: number,
): Mesh {
  const onBeam = model.elements.some(
    (element) => element.type === "CBEAM" && element.nodeIds.includes(nodeId),
  );
  if (!onBeam) return model;
  const node = model.nodes.find((candidate) => candidate.id === nodeId);
  if (node === undefined)
    throw new Error(
      `beam node ${nodeId} is not in the mesh — the mesh is inconsistent`,
    );
  return {
    nodes: [...model.nodes, { ...node, id: newId }],
    elements: model.elements.map((element) =>
      element.type === "CBEAM" && element.nodeIds.includes(nodeId)
        ? {
            ...element,
            nodeIds: element.nodeIds.map((id) => (id === nodeId ? newId : id)),
          }
        : element,
    ),
  };
}

// Make coupling `coupling`'s reference node a node of the beam its point lies
// on (beamOnAxis), if any; `couplings` are the model's couplings, whose nodes
// already on that beam stay where they are.
export function placeReferenceOnBeam(
  model: Mesh,
  coupling: { refNodeId: number; point: Vec3 },
  couplings: readonly { refNodeId: number }[],
  properties: readonly BeamProperty[],
  firstNodeId: number,
): Mesh {
  const body = beamOnAxis(coupling.point, properties);
  if (body === null) return model;
  const onBeam = new Set(
    model.elements
      .filter(
        (element) => element.type === "CBEAM" && element.propertyId === body,
      )
      .flatMap((element) => element.nodeIds),
  );
  const anchors = new Set(
    couplings
      .map((other) => other.refNodeId)
      .filter((id) => id !== coupling.refNodeId && onBeam.has(id)),
  );
  return threadBeamNode(model, body, coupling.refNodeId, anchors, firstNodeId);
}

// The regions (property ids) each coupling at a beam node joins: the beam's
// and those of the surface it grips, for the bodies held together
// (unconnectedBodies in lib/interfaces.ts). A coupling at a free reference
// point joins no body to another here.
export function beamCoupledBodies(
  couplings: readonly { refNodeId: number; faces: { nodeIds: number[] }[] }[],
  elements: readonly Pick<Element, "type" | "nodeIds" | "propertyId">[],
): number[][] {
  const beamOf = new Map<number, number>();
  for (const element of elements)
    if (element.type === "CBEAM")
      for (const id of element.nodeIds) beamOf.set(id, element.propertyId);
  if (beamOf.size === 0) return [];
  const gripped = couplings.filter((coupling) =>
    beamOf.has(coupling.refNodeId),
  );
  if (gripped.length === 0) return [];
  const bodiesOf = new Map<number, Set<number>>();
  for (const element of elements)
    for (const id of element.nodeIds) {
      let set = bodiesOf.get(id);
      if (!set) bodiesOf.set(id, (set = new Set()));
      set.add(element.propertyId);
    }
  return gripped.map((coupling) => {
    const regions = new Set([beamOf.get(coupling.refNodeId) as number]);
    for (const face of coupling.faces)
      for (const id of face.nodeIds)
        for (const body of bodiesOf.get(id) ?? []) regions.add(body);
    return [...regions].sort((first, second) => first - second);
  });
}
